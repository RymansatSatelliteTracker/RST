# 改修プラン：画面ズーム対応とレーダー canvas の高解像度化

要求は [`1_requirements.md`](./1_requirements.md) を参照。Issue：#277

## 確認事項の結果（本設計での決定）

| 項目 | 決定内容 |
|---|---|
| 倍率の範囲 | **25%〜150%**。要求の「非機能・影響確認」で 10%／25% の確認が求められているため下限を下げた（A-3 の案 50% から変更）。ただし実機確認の結果、Chromium は 25% 未満を表示上 25% に制限する（`setZoomFactor(0.1)` でも `devicePixelRatio`・表示幅が 25% と同じ）ため、下限は 25% とした。10% での確認は対象外とする |
| 1回あたりの変化量 | Electron 標準（約10%ずつ・上限なし）ではなく、**Chrome と同じ段階の倍率表**で切り替える（後述）。上限・下限での停止と、確認する倍率（25%／50%／125%／150%）への到達を確実にするため |
| 「表示」メニューの位置 | 「ファイル」と「設定」の間（Mac は「編集」と「設定」の間） |

## 全体構成

```
[メインプロセス]
  main.ts
    createWindow()
      ├─ webContents "before-input-event" ─▶ AppZoomUtil.handleKeyInput()  … キー操作
      └─ webContents "did-finish-load"    ─▶ AppZoomUtil.restoreZoom()     … 起動時の復元
  menu.ts
    「表示」メニュー ─(click)─▶ AppZoomUtil.zoomIn/zoomOut/resetZoom()
  AppZoomUtil.ts（新規）  … 倍率の計算、webContents への反映
  AppWindowUtil.ts        … 倍率の保存・取得（electron-store）

[レンダラプロセス]
  Radar.vue
    useDevicePixelRatio()（新規） … devicePixelRatio を ref で提供し、変化を監視
      ├─▶ useDrawRadar            … 変化時に再描画
      ├─▶ useDrawAntennaPosition  … 変化時に再描画
      └─▶ useDrawSatPass          … 変化時に再描画
  CanvasUtil.setupHiDpiCanvas()（新規） … canvas の解像度と座標系の設定
```

## A. 画面ズーム機能

### A-1. 倍率の段階表（AppZoomUtil）

#### 対象

- `src/main/util/AppZoomUtil.ts`（新規）

#### 定数

```ts
// 倍率の段階（Chrome 準拠）
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 1.5;
const ZOOM_DEFAULT = 1.0;
```

#### メソッド

| メソッド | 内容 |
|---|---|
| `getNextZoomFactor(current, direction)` | 段階表から次の倍率を返す（純粋関数）。`direction` は `"in"`／`"out"`。拡大時は `current` より大きい最小の段階、縮小時は `current` より小さい最大の段階を返す。該当がない（上限・下限）場合は `current` をそのまま返す。浮動小数の比較は誤差 0.001 を許容する |
| `normalizeZoomFactor(value)` | 保存値の検証。数値でない、有限でない、範囲外の場合は `ZOOM_DEFAULT` を返す |
| `getZoomAction(input, isMac)` | キー入力をズーム操作に変換する（純粋関数）。`"in"`／`"out"`／`"reset"`／`null` を返す（判定は A-2 を参照） |
| `zoomIn(wc)` / `zoomOut(wc)` / `resetZoom(wc)` | 現在の倍率（`wc.getZoomFactor()`）から次の倍率を求め、`wc.setZoomFactor()` で反映し、`AppWindowUtil.saveZoomFactor()` で保存する。倍率が変わらない場合は何もしない |
| `handleKeyInput(event, input, wc)` | `getZoomAction()` が `null` 以外の場合に `event.preventDefault()` を呼び、該当の操作を実行する |
| `restoreZoom(wc)` | `AppWindowUtil.getZoomFactor()` の値を `wc.setZoomFactor()` で反映する |

- 保存値が段階表にない値だった場合（手動編集等）でも、`getNextZoomFactor()` が「より大きい／小さい最も近い段階」に進むため、問題なく操作できる。

### A-2. キー操作

#### 方式

- `webContents` の `before-input-event` でキー入力を判定する。
  - メニューのアクセラレータだけでは、キーボード配列（US／JIS）やテンキーの違いを吸収しにくいため。
  - `event.preventDefault()` を呼ぶと、メニューのショートカットも抑止される。このため、メニュー側と二重に実行されることはない。
  - 起動時の初期化が終わるまで（独自メニューの設定前）は Electron のデフォルトメニューが有効になっているが、その間のズームキーもこちらで処理されるため、倍率の制限・保存が効く。

#### 判定（`getZoomAction`）

- 前提：`input.type === "keyDown"`、修飾キーが Mac は `meta`、それ以外は `control`、かつ `alt` なし。

| 操作 | 判定条件 |
|---|---|
| 拡大 | `input.key` が `"+"`／`"="`／`";"`、または `input.code === "NumpadAdd"` |
| 縮小 | `input.key` が `"-"`、または `input.code === "NumpadSubtract"` |
| リセット | `input.key === "0"`、または `input.code === "Numpad0"` |

- `Shift` の有無は問わない（`Ctrl + Shift + ;` は JIS配列の `Ctrl + +`、`Ctrl + Shift + =` は US配列の `Ctrl + +` になるため）。
- 制約：JIS配列の `Ctrl + Shift + -` は `key` が `"="` になり、拡大として扱われる。通常行わない操作のため許容する。

#### 対象

- `src/main/main.ts` の `createWindow()`

```ts
mainWindow.webContents.on("before-input-event", (event, input) => {
  AppZoomUtil.handleKeyInput(event, input, mainWindow.webContents);
});
mainWindow.webContents.on("did-finish-load", () => {
  AppZoomUtil.restoreZoom(mainWindow.webContents);
});
```

- 開発モードの Reload（Ctrl+R）でも `did-finish-load` が発生するため、倍率は維持される。
- DevTools にフォーカスがあるときのキー入力は対象外とする（DevTools 側の動作のまま）。

### A-3. メニュー

#### 対象

- `src/main/menu.ts`
- `src/common/I18nMsgs.ts`

#### 追加するメッセージ

| キー | en | ja |
|---|---|---|
| `GCOM_MENU_VIEW` | View | 表示 |
| `GCOM_MENU_ZOOM_IN` | Zoom In | 拡大 |
| `GCOM_MENU_ZOOM_OUT` | Zoom Out | 縮小 |
| `GCOM_MENU_ZOOM_RESET` | Actual Size | 実際のサイズ |

#### メニュー定義

```ts
{
  label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_VIEW),
  submenu: [
    { label: ...ZOOM_IN,    accelerator: "CmdOrCtrl+Plus", registerAccelerator: false, click: () => AppZoomUtil.zoomIn(getMainWindow().webContents) },
    { label: ...ZOOM_OUT,   accelerator: "CmdOrCtrl+-",    registerAccelerator: false, click: () => AppZoomUtil.zoomOut(...) },
    { label: ...ZOOM_RESET, accelerator: "CmdOrCtrl+0",    registerAccelerator: false, click: () => AppZoomUtil.resetZoom(...) },
  ],
}
```

- `accelerator` はメニューにショートカットを表示するためだけに指定する。実際のキー処理は A-2 で行うため、`registerAccelerator: false` にする（Windows/Linux で有効）。
  - Mac ではアクセラレータが登録されるが、A-2 の `preventDefault()` で抑止されるため二重には実行されない。
- 補助キー（`=`、`;`、テンキー）はメニューに表示しない。
- 位置：Mac 以外は「ファイル」の後、Mac は「編集」の後に追加する（どちらも「設定」の前）。
- 言語を切り替えてメニューを再生成したときも、そのまま反映される（`onLangClick` で `makeElectronMenu()` を再実行しているため）。

### A-4. 倍率の保存・復元

#### 対象

- `src/main/util/AppWindowUtil.ts`

#### 変更内容

- 既存の electron-store（`app_window`）に、キー `zoomFactor` を追加する（既存の `windowBounds` とは別のキー）。

| メソッド | 内容 |
|---|---|
| `saveZoomFactor(factor: number)` | `store.set("zoomFactor", factor)` |
| `getZoomFactor(): unknown` | `store.get("zoomFactor")` をそのまま返す。値の検証は `AppZoomUtil.restoreZoom()` 内で `normalizeZoomFactor()` により行う（AppWindowUtil と AppZoomUtil の相互参照を避けるため） |

- 保存のタイミング：倍率を変更するたびに保存する（終了時にまとめて保存しない）。アプリが異常終了しても倍率が残るため。
- E2E テストは `RST_E2E_USER_DATA_DIR` でユーザデータディレクトリを分けているため、普段使っている倍率はテストに影響しない（新しいディレクトリでは未保存なので 100% になる）。

## B. レーダー canvas の devicePixelRatio 対応

### 方針

- canvas の**描画解像度**（`canvas.width/height`）＝ CSS サイズ × `devicePixelRatio`
- canvas の**表示サイズ**（CSS の `width/height`）＝ 200×200（従来どおり）
- 描画前に `context.setTransform(dpr, 0, 0, dpr, 0, 0)` を設定し、描画処理は従来どおり CSS px（200×200 基準）の座標で行う。描画処理（線・円・弧）の座標計算は変更しない。

```
dpr = 1.5 の場合
  canvas.width/height = 300×300（描画解像度）
  style.width/height  = 200px×200px（表示サイズ）
  setTransform(1.5,…) で、座標 (200,200) → 描画解像度上の (300,300) になる
```

### B-1. devicePixelRatio の監視（新規）

#### 対象

- `src/renderer/components/organisms/Radar/useDevicePixelRatio.ts`（新規）

#### 内容

- `dpr: Ref<number>` を返す（初期値 `window.devicePixelRatio`）。
- `window.matchMedia(\`(resolution: ${dpr}dppx)\`)` の `change` イベントで変化を検知し、`dpr` を更新したうえで、新しい値でメディアクエリを登録し直す。
  - 画面ズーム、OS の表示スケール変更、異なるスケールのモニターへのウィンドウ移動のいずれでも検知できる。
- `onUnmounted` でリスナを解除する。

### B-2. canvas の解像度設定（CanvasUtil）

#### 対象

- `src/renderer/util/CanvasUtil.ts`

#### 追加メソッド

```ts
/**
 * canvas を devicePixelRatio に合わせた解像度に設定し、CSS px 座標で描画できるコンテキストを返す
 * @returns 解像度を変更した場合は resized = true（canvas の内容はクリアされている）
 */
public static setupHiDpiCanvas(canvas, cssWidth, cssHeight, dpr):
  { context: CanvasRenderingContext2D; resized: boolean } | null
```

- `Math.round(cssWidth * dpr)` と `canvas.width` が異なる場合だけ、`canvas.width/height` を変更する（変更すると内容と変換行列がリセットされるため、必要なときだけ行う）。
- 毎回 `context.setTransform(dpr, 0, 0, dpr, 0, 0)` を設定する（何度呼んでも結果は同じ）。

### B-3. Radar.vue

#### 変更内容

- 3枚の canvas から `:width` `:height` の属性バインドを削除し、表示サイズは `:style="STYLE_CANVAS"`（200px×200px）で指定する。
  - 描画解像度は B-2 で設定する。テンプレートの属性バインドと JS からの設定が衝突しないようにするため。
- `const { dpr } = useDevicePixelRatio();` を追加し、3つの描画フックに渡す。
- 衛星位置（`.sat_pos`）、東西南北の文字は HTML 要素で CSS px 指定のため、変更しない（ズームしてもずれない）。

### B-4. 描画フック

| 対象 | 変更内容 |
|---|---|
| `useDrawRadar.ts` | 引数に `dpr` を追加する。`onMounted` と `watch(dpr)` で `setupHiDpiCanvas()` → `drawViewLayout()` を実行する |
| `useDrawAntennaPosition.ts` | 引数に `dpr` を追加する。`watch([position, dpr], …, { flush: "post" })` で描画する。`flush: "post"` にすることで、`v-if` で canvas が作られた直後でも描画できる（現状は、最初の位置通知では canvas がまだ作られておらず、描画されない） |
| `useDrawSatPass.ts` | 引数に `dpr` を追加する。`updatePass()` と `clearPass()` で `setupHiDpiCanvas()` を使う。`watch(dpr)` では `currentAosDate` を初期化してから `updatePass()` を呼び、強制的に描き直す（`needRefresh()` の判定で描画がスキップされないようにするため） |

- 3ファイルの `clearRect(0, 0, 300, 300)` を `clearRect(0, 0, radius * 2, radius * 2)` に変更する（変換行列の設定後の CSS px 座標で全体を消す）。
  - 現状の 300 は固定値で、200×200 の canvas より大きい範囲を指定している。高解像度化後も CSS px 座標で消すので結果は同じだが、意図を明確にするため変更する。

### B-5. ダブルクリックでのアンテナ位置指定

- `useCanvasPosToAntennaPos.ts` は変更しない。
  - `event.clientX` と `getBoundingClientRect()` はどちらも CSS px で、ズームや dpr の影響を受けない。canvas の描画解像度を変えても、CSS サイズは 200×200 のままのため、変換結果は変わらない。

## ドキュメント

- `doc/30_画面設計/G2_メイン.md`
  - 画面概要に、メニューバー「表示」（拡大／縮小／実際のサイズ）とショートカット、倍率の範囲、保存・復元を追記する。
  - 「2.1.6 レーダ表示」に、表示倍率に合わせた解像度で描画することを追記する。
- `doc/10_アーキテクチャ/10_アーキテクチャ.md`：メニュー構成の記載があれば「表示」メニューを追記する（なければ変更しない）。

## テスト

### 単体テスト（Vitest）

| 対象 | ファイル | 主な観点 |
|---|---|---|
| `AppZoomUtil` | `src/__tests__/main/util/AppZoomUtil.test.ts`（新規） | `getNextZoomFactor`：途中の段階、上限・下限で止まること、段階表にない値からの移動、浮動小数誤差。`normalizeZoomFactor`：範囲外、NaN、undefined、文字列。`getZoomAction`：各キーと配列違い、テンキー、Mac/非Mac の修飾キー、Alt 付き、keyUp、修飾キーなし。`zoomIn` 等：`setZoomFactor` と保存が呼ばれること、上限では呼ばれないこと（webContents と store はモック） |
| `CanvasUtil.setupHiDpiCanvas` | `src/__tests__/renderer/util/CanvasUtil.test.ts`（追記） | dpr 1／1.5／2 での `canvas.width`、`resized` の値、同じ dpr で再実行したときに width を変更しないこと、`setTransform` の引数 |
| `useDevicePixelRatio` | `src/__tests__/renderer/components/organisms/Radar/useDevicePixelRatio.test.ts`（新規） | `matchMedia` の `change` で値が更新されること、アンマウントでリスナが解除されること |

- jsdom には canvas の描画機能がないため、描画フックの描画内容は実機で確認する。

### 自動での動作確認（実装時に一時的な Playwright テストで実施）

- Playwright の `page.keyboard` によるキー入力は、ブラウザ内部へ直接送られるため `before-input-event` が発生しない。キー操作の確認には Electron の `webContents.sendInputEvent()` を使う。
- 確認結果：各キー（`=`、`;`、`Shift+;`、テンキー `+`／`-`／`0`、`-`、`0`）、Ctrl なし・Alt 付きの無視、メニュー操作、上限 150%・下限 25% での停止、`app_window.json` への保存、再読み込み後の復元、倍率変更時のレーダー再描画（150% 時に描画解像度 375 ＝ 200 × 1.875）が期待どおりであること。

### 実機確認

- Ctrl +／−／0（US・JIS配列、テンキー）とメニュー操作で拡大・縮小・リセットできること。上限・下限で止まること。
- 再起動後に倍率が復元されること。
- 倍率 25%／50%／100%／125%／150% で、ホーム画面と各設定ダイアログが操作できること。
- 各倍率と OS の表示スケール 150% で、レーダーがくっきり表示されること。倍率を変えた直後もレーダー・軌道・アンテナ向きが描き直されること。
- 各倍率でレーダーをダブルクリックし、意図した方位・仰角にアンテナ位置が指定されること。
- 言語を切り替えたときに「表示」メニューの文言が切り替わること。
- Mac で Cmd +／−／0 が1回ずつ動作すること（二重に実行されないこと）。※ Mac 実機がある場合
