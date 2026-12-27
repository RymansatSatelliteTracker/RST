# 改修プラン

`1_requirements.md` を踏まえた改修プラン。YAESU無線機（FT-991/991A、FT-897/897D）のCAT制御を、既存のICOM(CI-V)制御と同じ構造で追加する。

## 0. 設計方針（要約）

本改修は2フェーズで実施する。
- **フェーズ1：現状のリファクタリング**（§11）。ICOM実装の挙動は変えず、YAESUでも共通利用できる部分（ロック、待機タイマー、通知処理）を切り出す。
- **フェーズ2：CAT対応**（§1〜§10、§12、§13）。フェーズ1で切り出した部品を使ってYAESUコントローラを追加する。

§1〜§10 は、フェーズ1が完了している前提で記述する。

1. 既存の `TransceiverControllerBase`（上位IF）は変更せず、YAESU用コントローラ `TransceiverYaesuController` を追加し、`TransceiverControllerFactory` のYAESU分岐を有効化する。レンダラ側（ドップラー補正、`TransceiverCtrl`配下）は変更しない。
2. 機種ごとにCATの体系が大きく異なる（FT-991：ASCII／AI通知あり、FT-897：5バイトバイナリ／通知なし／VFO切替方式）ため、**制御フロー（スケジューリング・状態管理・待機制御）は共通のController**、**ワイヤレベルのコマンド生成・応答解析は機種別のProtocolクラス**に分離する（Strategyパターン）。FTM/FT-8xx系の追加は、Protocolクラスを追加するだけで済む構造にする。
3. 既存のICOM実装（`TransceiverIcom*`）は、**フェーズ1の範囲（§11）を除いて変更しない**（リグレッション回避）。共通化する処理は、ロックと待機タイマーを部品クラス（継承ではなく合成）に切り出し、通知系のヘルパーを基底クラスへ引き上げるものに限る。ICOMのコマンド送受信（`sendAndSyncRecv`）やバンド制御は共通化せず、YAESU側は `TransceiverYaesuSerialIo` で新規に用意する。
4. 設定画面は、既にメーカー選択・機種選択・ボーレート選択が機種定義ファイル（`transceiver.json`）駆動のため、定義追加とCI-V欄の出し分け、ストップビット対応を行う。あわせて、運用モードの選択肢を機種ごとに絞り込み・表示ラベルを切り替える（§12）。

### 0.1 既存実装の調査で分かった前提（設計に影響する点）

- `transceiver.json`（機種定義）は **起動ごとに初期データで上書き**される（`AppConfigUtil.initTransceiverJson`）。定義の追加は既存ユーザーにも自動反映される。
- `AppConfigUtil.getTransceiverConfig()` は `JSON.parse(...) as AppConfigTransceiverModel` で**型変換するだけ**で、クラスのインスタンスを生成しない。そのため、機種定義クラスのフィールドに初期値を書いても、JSONで省略した項目には反映されない（`undefined` になる）。機種定義に追加する項目は optional とし、使用側で既定値を補う。
- ICOMの `setSatelliteMode(false)` は「同じ値ならスキップ」し、状態の初期値がOFFのため、**起動時にサテライトモードOFFのコマンドは実際には送信されない**（現状の挙動。ICOMの特性テストではこの挙動を固定する）。YAESUでは起動時の状態を確定させるため、Protocolの `init` でSPLIT OFFを明示的に送信する（§4.3、§5.2）。
- `transceiver.json` には YAESU(`makerId=2`)に FT-847（`transceiverId=1`）が既にあるが、コントローラ未実装のためYAESUを選ぶと `InvalidArgumentError` になる状態。
- `SerialComm` は **ストップビットが 1 固定**（`createSerialPort`）。FT-991・FT-897はともに**ストップビット2**が必須のため、対応が必須。
- 設定画面のCI-Vアドレス欄は現状「ICOM以外は `disabled`」で、非表示ではない。接続テスト（`ApiSirial.tryOpen`→`SerialTrialService.open`→`SerialComm`）も別経路でシリアルを開くため、ストップビットの受け渡しが必要。
- 20261010-207-tx-skip の改修により、**無線機→RSTのTx周波数通知はレンダラ側で常に破棄**される。そのため、YAESUコントローラは無線機側のTx周波数・Txモードを読み取る必要がない（FT-897でTx VFOの読み取りにVFO切替が必要な問題が回避できる）。ただしRx側の周波数・モードは読み取りが必要。

## 1. 全体構成

```
TransceiverControllerBase（既存・変更なし）
  └ TransceiverSerialControllerBase（既存・stopBits引数を追加）
       ├ TransceiverIcomController（既存・フェーズ1で共通部品を利用する形に変更）
       └ TransceiverYaesuController（新規）… スケジューリング／状態／待機制御
              │ uses
              ├ TransceiverYaesuState（新規）…… RST側の要求値・無線機側の取得値の保持
              ├ TransceiverYaesuSerialIo（新規）… 送信、応答待ち（排他）、フレーム分割
              └ TransceiverYaesuProtocol（新規・interface）
                    ├ TransceiverYaesuFt991Protocol（新規）
                    │     ├ TransceiverYaesuFt991CmdMaker（新規）
                    │     └ TransceiverYaesuFt991RecvParser（新規）
                    └ TransceiverYaesuFt897Protocol（新規）
                          ├ TransceiverYaesuFt897CmdMaker（新規）
                          └ TransceiverYaesuFt897RecvParser（新規）
```

- YAESU用の新規ファイルは `src/main/service/transceiver/controller/yaesu/` に配置する（ファイル名は `TransceiverYaesu*`）。`controller/` 直下のファイル数が増えすぎるのを避けるためで、既存のICOMファイルは移動しない。テストも `src/__tests__/main/service/transceiver/controller/yaesu/` に配置する。
- フェーズ1で追加する共通部品（`TransceiverLock`、`TransceiverWaitTimer`）は `controller/` 直下に配置する（ICOMとYAESUの両方が使うため）。
- YAESUコントローラは、`TransceiverLock`（排他）と `TransceiverWaitTimer`（無線機側操作後の送信一時停止）を合成して使う。

## 2. 用語・RSTと無線機の対応

| RST側 | 意味 | FT-991 | FT-897 |
| --- | --- | --- | --- |
| Rx（downlink） | 受信周波数 | VFO-A | 接続時に表示されているVFO（以降「Rx VFO」） |
| Tx（uplink） | 送信周波数 | VFO-B | もう一方のVFO（以降「Tx VFO」） |
| サテライトモードON | 衛星運用 | SPLIT ON（`FT3;`、VFO-Bで送信） | SPLIT ON（`02`） |
| サテライトモードOFF | 通常運用 | SPLIT OFF（`FT2;`、RSTのuplinkとして扱う） | SPLIT OFF（`82`、同左） |

- ICOMと同様に、**サテライトモードOFF時は、無線機から受信した周波数／モードをアップリンク（uplink）として通知する**（`procRecvFreqData`/`procRecvOpeMode`の挙動に合わせる）。サテライトモードON時は、Rxの値をダウンリンク（downlink）として通知する。
- FT-897は現在のVFO(A/B)を取得するコマンドがない。そこで **「接続時に表示されているVFOをRx VFOとみなす」** ことで、A/Bを区別せずに運用できる（RSTにとってはRxとTxが区別できればよく、A/Bの別は問題にならない）。ユーザーが運用中にVFOを手動で切り替えた場合はRx/Txが入れ替わるため、制限事項としてドキュメントに記載する（§9）。
- FT-897のSPLIT動作（表示中のVFOで受信し、もう一方のVFOで送信）は実機で確認する（§10の確認事項）。

## 3. 共通コンポーネントの設計

### 3.1 `TransceiverYaesuProtocol`（interface、新規）

機種別のワイヤレベル処理を抽象化する。**VFO切替などの機種固有の手順は各Protocol内部に閉じ込め**、Controllerは「Rx/Txの周波数・モードを設定／Rxを読み取る」という論理操作のみを呼び出す。

```ts
/** バンド（RST側の論理的な区別） */
export type YaesuBand = "RX" | "TX";

/** 無線機から読み取った（または通知された）周波数・モード */
export type YaesuRxStatus = { freqHz: number | null; modeText: string | null };

/** 自動通知（AI）の解析結果 */
export type YaesuNotify =
  | { type: "FREQ"; band: YaesuBand; freqHz: number }
  | { type: "MODE"; band: YaesuBand; modeText: string };

export interface TransceiverYaesuProtocol {
  /** 無線機側の操作を自動通知（AI）で受け取れるか */
  readonly supportsAutoInfo: boolean;

  /** 接続直後の初期化（AI有効化、VFO/SPLITの初期状態設定など） */
  init(io: TransceiverYaesuSerialIo): Promise<void>;
  /** 切断前の終了処理（AI無効化など） */
  term(io: TransceiverYaesuSerialIo): Promise<void>;

  /** 周波数を設定する。成功時true */
  setFreq(io: TransceiverYaesuSerialIo, band: YaesuBand, freqHz: number): Promise<boolean>;
  /** 運用モード（RSTのモード名）を設定する。成功時true */
  setMode(io: TransceiverYaesuSerialIo, band: YaesuBand, modeText: string): Promise<boolean>;
  /** SPLIT（サテライトモード）を設定する */
  setSplit(io: TransceiverYaesuSerialIo, isOn: boolean): Promise<boolean>;
  /** Tx側のCTCSSトーンを設定する（toneHz=nullでOFF） */
  setTone(io: TransceiverYaesuSerialIo, toneHz: number | null): Promise<boolean>;

  /** Rx側（Rx VFO）の周波数・モードを読み取る。失敗時はnull */
  readRx(io: TransceiverYaesuSerialIo): Promise<YaesuRxStatus | null>;

  /** Tx周波数を無線機へ送信する最小の変化量（Hz）。前回送信値との差がこれ未満の場合は送信しない（0は毎回送信） */
  getTxFreqSendThresholdHz(modeText: string): number;
  /** 定期読み取り（readRx）を何周期に1回行うか（1＝毎周期）。AIの再有効化もこの周期で行う */
  readonly pollEveryCycles: number;
  /** 定期読み取りの周期で、自動通知を再有効化する（AI非対応の機種は何もしない） */
  refreshAutoInfo(io: TransceiverYaesuSerialIo): Promise<void>;

  /** 受信バッファから1フレームずつ切り出す（FT-991：`;`区切り、FT-897：応答長固定のため応答待ち側で処理） */
  extractFrames(buffer: Buffer): { frames: Buffer[]; rest: Buffer };
  /** 自動通知フレームを解析する（通知非対応の機種は空配列） */
  parseNotify(frame: Buffer): YaesuNotify[];
}
```

- ストップビットはProtocolに持たせず、**機種定義（`transceiver.json` の `stopBits`）から取得する**（§6.3）。`transceiver.json` は起動ごとにアプリ同梱の初期データで上書きされるため、アプリのバージョンとずれることはない。

### 3.2 `TransceiverYaesuSerialIo`（新規）

ICOMの `sendAndSyncRecv` 相当の送受信処理を、Controllerから切り出したクラス。

- `send(bytes: Uint8Array): Promise<boolean>`：応答を待たない送信（`TransceiverSerialControllerBase.sendSerial`を使用）。
- `sendAndRecv(bytes, options: { expectBytes?: number; expectPrefix?: string; timeoutMs: number }): Promise<Buffer | null>`：送信して応答を待つ。タイムアウト時は `null`。
  - FT-991（`;`終端）：`expectPrefix`（例：`"FA"`）で始まるフレームが来たら応答とみなす。それ以外のフレームは自動通知として `onNotify` に回す。
  - FT-897（固定長）：`expectBytes`（`03`なら5、`F7`/`E7`なら1）に到達したら応答とみなす。
- `@synchronized()` により、送受信は常に1件ずつ（ICOMの`sendAndSyncRecv`と同様）。
- 受信データは `onRecv(data)` で受け取り、`recvBuffer` に追加→`protocol.extractFrames` で切り出す。応答待ち中でないフレームは `onNotify(frame)` へ渡す（FT-991のAI通知）。
- コマンド間の最小間隔（`interCommandDelayMs`、FT-897向け）をオプションで持つ。初期値はFT-897=50ms（実機で調整、§10）、FT-991=0ms。

### 3.3 `TransceiverYaesuState`（新規）

ICOMの `TransceiverIcomState` から、YAESUでは不要な概念（メイン/サブ切替 `isMain`、データモード分離、Rx読み取り待ち `isRxReadPending`）を除いた簡素版。

- 保持する値：
  - `isSatelliteMode`
  - RST→無線機の要求値：`reqRxFreqHz` / `reqTxFreqHz` / `reqRxMode` / `reqTxMode`（RSTのモード名のまま保持）
  - 要求の更新フラグ：`isReqRxFreqUpdate` / `isReqTxFreqUpdate` / `isReqRxModeUpdate` / `isReqTxModeUpdate`
  - 無線機→RSTの取得値：`recvRxFreqHz`、`currentRxMode`、`currentTxMode`
- メソッド：`setReqRxFreqHz(freq, isForce)` / `setReqTxFreqHz` / `setReqRxMode(mode, isForce)` / `setReqTxMode` / `setRecvRxFreqHz` / `isRxUpdate()` / `isTxUpdate()` / `resetAll()`。
- 仕様はICOMの同名メソッドに合わせる（同一値は `isForce` でない限り更新フラグを立てない）。
- Rx読み取り待ち（`isRxReadPending`）を持たない理由：ICOMでは「Tx（サブ）のダイヤル操作でRxが連動変化し、Rxがトランシーブ通知されない」ために必要だったが、YAESUではTx VFOの変更はRxに影響しない（かつTx周波数の通知は破棄される）ため不要。

### 3.4 `TransceiverYaesuController`（新規）

`TransceiverSerialControllerBase` を継承。ICOMコントローラ（`TransceiverIcomController`）と同じ外部インターフェース・同じ制御の流れを提供する。

#### start()

1. `openSerial()`（`stopBits` は機種定義の `stopBits ?? 1` を渡す。§6.1、§6.3）。
2. `protocol.init(io)`（SPLIT OFFを明示的に送信。状態 `isSatelliteMode` もOFFで初期化する）。ICOMの `setSatelliteMode(false)` は同じ値だとスキップされ、起動時に送信されない（§0.1）ため、YAESUでは `setSatelliteMode` を経由せず `init` で送信する。
3. `readRx` で初期の周波数・モードを取得して通知する（ICOMの`initTranceiver`相当）。
4. `autoTrackingIntervalSec` 間隔で定期処理（§3.4.1）を開始する。

#### 3.4.1 定期処理（`TransceiverLock` で多重実行を防止）

```
ループ（autoTrackingIntervalSec間隔）:
  1. 無線機接続が準備完了でない → シリアル未接続を通知し、タイマー停止
  2. 前回処理中 → スキップ
  3. 無線機側ダイヤル操作の待機中（waitTimer.isWaiting()）:
       - FT-991（AI）：送信せず終了（通知受信で待機タイマーが更新される）
       - FT-897（ポーリング）：送信は行わず、readRx のみ実行し、変化があれば待機を延長（§3.4.3）
  4. Rxの更新要求あり → Rx周波数、Rxモードを設定（setFreq / setMode、band="RX"）
  5. サテライトモードON かつ Txの更新要求あり → Tx周波数、Txモードを設定（band="TX"）
       - Tx周波数は、前回送信値との差が getTxFreqSendThresholdHz 未満なら送信しない（§3.4.1.1）
  6. 定期読み取りの周期（pollEveryCycles）に当たり、かつ今周期にRxの設定を送っていない場合、
     readRx でRx周波数・モードを取得して変化を検知する（§3.4.2.1、§3.4.3）
       - FT-897：毎周期（pollEveryCycles=1）
       - FT-991：5周期に1回（pollEveryCycles=5）。あわせて refreshAutoInfo（AI1;再送）を行う
```

- 設定コマンドを送った直後は、読み取りで同じ値が返る前提で読み取りは行わない（ICOMの「RST側から設定した直後は取得しない」と同じ方針）。
- FT-991のTx側は、周波数は `FB`で直接設定、**モード・トーンはVFO入替（`SV;`）方式**（§4.2）のため、Txモード・トーンが変化したときのみ入替する。周波数の更新のみで入替しない。
- 設定が失敗した場合（`setFreq`/`setMode` が false）、更新フラグは下ろさず次周期で再試行する。リトライは最大3回（`MAX_CMD_SEND_RETRY_COUNT`、ICOMと同値）。

#### 3.4.1.1 Tx周波数の送信間引き

FT-897はTx周波数の設定にVFO切替（`81`→設定→`81`）が必要で、切替の間は受信がTx周波数に移る。ドップラー補正中はアップリンク周波数が毎周期変化するため、毎周期送信すると受信が周期的に途切れる。そこで、**前回無線機へ送信したTx周波数との差が閾値以上になったときだけ送信する**。

- 閾値はProtocolが運用モードに応じて返す（`getTxFreqSendThresholdHz(modeText)`）。初期値（実機で調整、§10-13）：

  | 機種 | SSB / CW / DIG系（LSB・USB・CW・LSB-D・USB-D） | FM系（FM・FM-D・AM） |
  | --- | --- | --- |
  | FT-897 | 50Hz | 500Hz |
  | FT-991 | 0Hz（毎回送信。`FB`で直接設定でき受信に影響しないため） | 0Hz |

- 前回送信値は `TransceiverYaesuState.lastSentTxFreqHz` に保持する。以下の場合は閾値によらず送信する：`initAutoOn`、`setFreq(..., isForce=true)`、サテライトモードの切替直後、Txモードの変更時、前回送信値が未設定（0）の場合。
- 差が閾値未満のまま残った分（最大で閾値未満）は、運用上の誤差として許容する（SSBで50Hz未満、FMで500Hz未満）。

#### 3.4.1.2 起動時の応答タイムアウト判定

ICOMの `checkRecvTimeout` と同様に、接続直後（`RECV_TIMEOUT_SEC_FOR_BOOT`＝2秒）に無線機から一度も応答（FT-991はAI通知含む、FT-897は`03`の応答）がない場合は、ボーレートの設定違いや無線機の電源オフとみなし、以下を行う。

- 定期処理を停止し、シリアルをクローズする。
- `freqCallback` / `modeCallback` に失敗（`SYSTEM_TRANSCEIVER_SERIAL_RECV_TIMEOUT`）を通知する。この通知処理は、フェーズ1で基底クラスの共通メソッド `notifyRecvTimeoutError()` に切り出したものを使う（§11）。

#### 3.4.2 FT-991：AI通知の処理（無線機側操作の検知）

- `io.onNotify` で `protocol.parseNotify(frame)` を呼び、結果を処理する。
  - `FREQ`/`MODE` 通知 → ICOMの`procRecvFreqData`/`procRecvOpeMode`相当の処理でRSTへ通知（`freqCallback`/`modeCallback`）。
  - 通知を受けたら `notifyDopplerShiftWaiting()` を呼び、`waitTimer.start(TRANSCEIVE_WAIT_MS)`（周波数）／`waitTimer.start(TRANSCEIVE_MODE_WAIT_MS)`（モード）で送信を一時停止する（ICOMと同じ定数を使用）。
- **RST自身の設定による通知の除外**：RSTがCATで設定した周波数・モードが、AIで通知として戻ってくるかは実機で確認が必要（§10）。戻ってくる場合に備え、「直近にRSTが設定した値と同一の通知は、一定時間（500ms）無視する」判定をStateに持たせる（実機で戻ってこないと確認できれば削除可）。
- **VFO入替中（§4.2）の通知は全て除外する**（入替中フラグON中と、解除後500ms間）。
- 通知対象は **Rx側（VFO-A）のみ**（`FA`、`MD0`、`IF`）を処理し、VFO-B（Tx）の通知（`FB`、`OI`）は破棄する（レンダラ側でも破棄されるため）。`?;`（エラー応答）は警告ログのみ。

#### 3.4.2.1 FT-991：定期読み取りとAIの再有効化

AIは無線機の電源を切るとOFFになる（マニュアル記載）。接続中に無線機の電源を入れ直すと、以降は無線機側の操作が通知されなくなる。また、Setコマンドに応答がないため、設定が反映されたかを確認する手段がない。そこで、FT-991でも低頻度の定期読み取りを行う。

- 5周期に1回（`pollEveryCycles=5`。既定の制御間隔1秒なら5秒ごと）、`IF;` でRx（VFO-A）の周波数・モードを読み取り、`AI1;` を再送する（`refreshAutoInfo`）。
- 読み取った値の扱いはFT-897のポーリング（§3.4.3）と同じ：RSTが直近に設定した値と異なれば、無線機側の操作として通知し、送信を一時停止する。
- 今周期にRxの設定を送った場合は読み取りを次周期に回す（設定直後の読み取りで、反映前の値を「無線機側の操作」と誤認しないため）。

#### 3.4.3 FT-897：ポーリングによる検知

- `readRx`（`03`コマンド）で取得した周波数・モードを、`state.recvRxFreqHz` / `state.currentRxMode` と比較する。
- **変化あり**（＝無線機側のダイヤル／モード操作）：ICOMのトランシーブ受信と同様に、`freqCallback`/`modeCallback` で通知し、`notifyDopplerShiftWaiting()` ＋ `waitTimer.start(...)`。
- **ただし、前回値からアマチュアバンドをまたぐ変化は「VFOずれ」とみなし、RSTへ通知しない**（FT-897で運用中にVFOが手動で切り替えられると、`03`がTx VFOの周波数を返し、それをRxとしてRSTへ通知してしまうため）。
  - 判定：読み取り値のバンド区分（`TransceiverUtil.analizeAmateurBandRange`：`144`／`430`／`1200`／`""`（帯域外））が、**前回の読み取り値とも、RSTが直近に要求したRx周波数（`reqRxFreqHz`）とも異なる**場合にVFOずれとする。前回値が未取得（0）の場合は判定しない。
  - RSTの要求値も比較するのは、衛星の切り替え等でRST自身がRxを別のバンドへ設定した直後の読み取り（前回値とはバンドが異なるが、要求値とは一致する）を、VFOずれと誤判定しないため。
  - VFOずれと判定した場合は、警告ログを出し、取得値を状態に反映しない（自動修復はしない。誤ったVFO切替で状況を悪化させないため）。ユーザーが元のVFOに戻せば、次の読み取りで前回値と同じバンドに戻り、通常の処理に復帰する。
  - 同じ規則をFT-991の定期読み取り（§3.4.2.1）にも適用する（`SV;`入替の取り残しなどへの備え）。
- **変化なし**かつ待機中でない場合：何もしない。待機中に変化が止まった場合は、待機タイマー満了で自動的に再開する（ICOMと同じ）。
- 周波数分解能：FT-897のCAT周波数は10Hz単位。RST側から設定した値は10Hz単位に丸められるため、比較は10Hz単位に丸めた値で行う（丸めによる誤検知を防止）。

#### 3.4.3.1 FT-897：VFOずれの検知中の書き込み停止（追加改修）

**経緯（2026-12-27 実機確認）**：サテライトモードOnの状態で、無線機側でTx VFOが表示された後、RSTでTx周波数を変更したところ、Tx周波数がRx VFOに書き込まれた（RSTは、Rx VFOが表示されている前提で `81` を送信するため）。警告ログは出ていたが、書き込みは継続していた。意図しない周波数で送信するおそれがあるため、VFOずれの間は書き込みを止める。

**現状の問題点**
- VFOずれを検知しても、`sendRx` / `sendTx` は停止しない。
- VFOずれの判定は、定期読み取りでのみ行う。Rxを送信した周期は読み取りを省略するため、Auto中（毎周期Rxを送信）は、検知の前にRx周波数をTx VFOへ書き込んでしまう。書き込み後は、読み取り値がRxのバンドになるため、以後も検知できない。

**対象**：FT-897で、サテライトモードOnの場合のみ（VFOを切り替えて書き込むのは、この場合のみのため）。FT-991はTx周波数を `FB` で直接設定するため、対象外。サテライトモードOffの場合と、下記の条件に該当しないバンドの変化は、従来どおり（§3.4.3）とする。

**検知**
- 無線機への書き込みの直前に、`03` で表示中のVFOの周波数を読み取り、判定する（従来の定期読み取りを、書き込みの前へ移す。従来は読み取りを省略していた、Rxを送信する周期は約0.1秒増える）。
- VFOずれの条件：読み取り値のバンドが、**Tx VFOへ最後に書き込んだ周波数のバンドと一致し、かつRx VFOの周波数（最後に読み取った、または書き込んだ値）のバンドと異なる**。
  - RSTの要求値（`reqRxFreqHz` / `reqTxFreqHz`）とは比較しない。RxとTxのバンドが逆の衛星へ切り替えた直後は、要求値が先に入れ替わり、正常な状態をずれと誤判定するため。
  - `lastSentTxFreqHz` は、モード変更時に送信間引きの解除のため0に戻るので使用せず、Tx VFOへ書き込んだ値を別に保持する。
- 条件に該当した場合は、`F7` で送信状態を確認する。送信中は、SPLITによりTx VFOの周波数が返る可能性があるため、VFOずれとはせず、その周期の書き込みのみ見送る（通知しない）。送信状態を取得できない場合も同様とする。受信中の場合は、`03` で読み取り直し、再び条件に該当したときに確定する（最初の読み取りの直後にPTTが離された場合の誤検知を防ぐため）。
- 読み取りに失敗した場合（無応答、解析不可）は、表示中のVFOを確認できないため、その周期の書き込みを見送り、次の周期に再試行する。

**検知中の動作**
- RxとTxの周波数・運用モード・トーンを書き込まない。`81`（VFO切り替え）も送信しない（自動では戻さない。利用者がTx VFOを確認している可能性があるため）。
- RSTからの要求は `state` に保持し、最新の値で上書きする。
- 毎周期の読み取りは継続する（復帰の検知のため）。読み取り値はRSTへ通知しない。
- AutoOn、AutoOffの処理でも、書き込みの前に同じ判定を行う。書き込めなかったトーンの設定は保持し、復帰後に送信する（現状は、送信中などで設定できなかったトーンは再試行していない）。トーンの保持と再送も、本機能の対象機種（FT-897）のみとし、FT-991の動作は変えない。

**復帰**：読み取り値のバンドが、Rx VFOの周波数のバンドに戻ったら、書き込みを再開する。「Tx VFOのバンドでなくなった」ことでは復帰としない（2026-12-28の実機確認で、検知中にTx VFOが146MHzを超えて変更されるとバンドの範囲外となり、復帰と誤判定してRxとTxが逆のVFOに書き込まれたため、修正した）。Txの周波数・運用モードは、検知中に無線機側で変更された可能性があるため、送信間引きによらず必ず送信する。Rxと、トーンは、保持している要求がある場合のみ送信する（検知中にRx VFOへは書き込んでいないため）。

**画面への通知**：`onNoticeMessage`（トースト）で、検知時と復帰時に1回ずつ表示する。警告ログも同じタイミングで1回ずつとする（現状は毎周期出力）。

| タイミング | 種別 | 日本語 | 英語 |
| --- | --- | --- | --- |
| 検知時 | エラー | 無線機のVFOが切り替えられたため、周波数の設定を停止しました。無線機のVFOを元に戻してください | The radio VFO was switched, so frequency control has been paused. Switch the VFO back on the radio. |
| 復帰時 | 情報 | 無線機のVFOが元に戻ったため、周波数の設定を再開しました | The radio VFO was restored. Frequency control has resumed. |

**処理の流れ（1周期）**

```
毎周期、最初に 03 で読み取る（書き込みの要求の有無によらない。従来の定期読み取りを兼ねる）
  ├ 読み取り失敗 ............ 書き込みを見送る（次の周期に再試行）
  ├ VFOずれの条件に該当
  │   ├ F7：受信中 .......... 03 で再確認し、検知状態にする（初回のみ通知）。書き込まない
  │   └ F7：送信中・不明 .... 書き込みを見送る
  └ 該当しない .............. 検知状態なら解除・通知し、書き込む
```

**実装の分担**：判定に使う値と検知状態は `TransceiverYaesuState`、判定と停止・再開・通知は `TransceiverYaesuController`、送信状態の取得（`isTransmitting`）は `TransceiverYaesuProtocol` の任意実装のメソッドとし、実装している機種（FT-897のみ）を「書き込み前の確認が必要な機種」とする（コントローラに機種の判定を書かない）。

**他機種への影響**：`TransceiverYaesuController` はFT-991と共用のため、追加する処理は全て「書き込み前の確認が必要な機種」の場合のみ実行し、FT-991の送信コマンド、順序、周期、通知、ログは変えない。ICOMは別のコントローラのため影響しない。今後、専用のサテライトモードを持つ機種（FT-847など。現在は未対応）を追加する場合は、Rx/Txを個別に設定できるため、本機能は無効とする。

**残る制限**
- RxとTxが同じバンドの場合は、表示中のVFOを区別できず、検知できない。
- 接続後、Tx VFOへ一度も書き込んでいない間は、検知できない。
- 確認から書き込みまでの間（0.1秒程度）にVFOが切り替えられた場合は、防げない。
- 切り替えから検知までの間（最大1周期）に、Tx VFOがアマチュアバンドの範囲外に変更された場合は、検知できない。
- Rx VFOの周波数がアマチュアバンドの範囲外の場合は、Tx VFOが範囲外に変更されると、復帰と区別できない。
- Rx VFOを、無線機側の操作でTxと同じバンドへ変更した場合も、VFOずれとみなして停止する。元のバンドに戻すと再開する。

#### 3.4.3.2 ダイヤル操作の続きが、RSTの値に戻される不具合（追加改修）

**事象（2026-12-28 実機確認、FT-897、サテライトモードOn・AutoOn）**：無線機のダイヤルで周波数を変えると、2回に1回程度、RST側の周波数に戻る。

**原因A：検知後の一時停止中に、続きの操作を検知できない**

1. ダイヤル操作を検知し、Rx周波数を画面へ通知する。送信を2秒間停止する。
2. 画面のRxが変わると、画面から同じ周波数の設定要求が返ってくる（無線機から受け取った値の折り返し）。
3. 送信の停止中のため、この要求は未送信のまま残る。`applyRx` は、未送信の要求がある間は読み取り値を無視する（RST側を優先する）ため、停止中の続きの操作を検知できない。
4. 停止の解除後に、2の古い値が無線機へ書き込まれ、続きの操作が取り消される。

ログ（抜粋）：00:14:44.600 に 437800210 を検知した後、2秒間は変化を検知せず、00:14:46.621 に 437800210 を書き込んでいる。同じ動作が全ての操作で繰り返されている。サテライトモードOffでは、画面から要求が返らないため発生せず、0.5秒ごとに検知できている（00:14:27〜29）。

**原因B：ドップラーシフト補正でRxを送信する周期は、操作を検知できない**（コードの確認で判明。実機では未確認）

- Rxを送信した周期は、読み取り値を反映しない。衛星が補正の範囲内にあり、毎周期Rxを送信している間は、ダイヤル操作を検知できず、補正値で上書きされる。
- §3.4.3.1 の対応により、書き込みの前に読み取るようになったため、送信の前に操作の有無を判定できる。

いずれも、§3.4.3.1、#279の対応より前からある問題。ICOMは、未送信の要求があっても受信値を反映するため、該当しない。

**対応**

| 対象 | 内容 |
| --- | --- |
| A：`TransceiverYaesuState.setReqRxFreqHz` | 強制設定でなく、要求値が無線機の現在のRx周波数（`recvRxFreqHz`）と同じ場合は、送信不要のため、未送信の要求として扱わない（残っている古い要求も取り下げる）。続きの操作を検知でき、一時停止も延長される。運用モード（`setReqRxMode`）にも同じ問題があるため、同様に対応する |
| B：`TransceiverYaesuController.sendAndRecvWithVfoCheck` | 書き込みの前に、読み取り値とRx VFOの既知の値（`recvRxFreqHz`）を比較し、異なる場合は無線機側の操作とみなす。未送信のRx周波数の要求を取り下げて画面へ通知し、送信を一時停止する（その周期は書き込まない）。運用モードの操作も、書き込みの前に検知する |

- Bの例外：次の場合は、従来どおりRST側を優先する。AutoOnなどの強制設定の要求がある場合、VFOずれから復帰した周期。
- 一時停止中に画面で周波数が変更された場合は、停止の解除後に、画面の値を書き込む。ただし、その後さらに無線機側で操作された場合は、後から行われた無線機側の操作を優先する（当初案では、RST側を優先としていた。ドップラーシフトの再開時間を2秒より短く設定した場合に、停止中に届く補正の要求と画面での変更を区別できず、続きの操作が再び取り消されるため変更）。
- Aは、FT-991にも適用される。FT-991も同じ処理のため、停止中の続きの操作の通知が無視される問題がある。送信するコマンドの種類と順序は変わらないが、無線機と同じ値の書き込みがなくなる。Bは、FT-897のサテライトモードOnの場合のみ。
- 残る制限：読み取りから書き込みまでの間（0.1秒程度）の操作は、上書きされることがある。FT-991のドップラーシフト補正中（B相当）は、実機がないため、今回は対象外とする。

#### 3.4.3.3 FT-897：運用モードの変更による周波数のずれ（追加改修）

**事象（2026-12-28 実機確認）**：無線機がAMの状態から、USB-D（DIG）でAutoOnしたところ、Rxが437.800000MHzではなく437.797880MHzになった。FT-897は、DIGと他のモードを切り替えると、周波数が2120Hz動く。RSTは周波数→モードの順に書き込むため、書き込んだ周波数がずれる。さらに、次の読み取りで無線機側のダイヤル操作と誤認し、基準周波数も変わる。Txも同じ順で書き込むため、ずれるおそれがあり、Txは読み取らないため検知できない。

**対応**
- FT-897は、Rx・Txとも、**運用モード→周波数の順**に書き込む（AutoOn、定期処理とも）。
- 運用モードのみを変更した場合も、周波数を書き込み直す（Rxは最後に読み取った、または書き込んだ値、Txは最後の要求値。Txは送信間引きによらない）。
- Txの運用モードを書き込めなかった場合（送信中など）は、周波数も書き込まず、次の周期に両方を書き込む。
- 機種の判定は、Protocolの `isFreqShiftedByMode`（FT-897のみtrue）で行う。ずれの幅は無線機のメニューなどで変わる可能性があるため、幅を計算して補正する方式とはしない。FT-991の書き込みの順序は変えない。
- 無線機側でモードを切り替えた場合は、従来どおり、動いた後の周波数をRSTに反映する。

#### 3.4.4 その他メソッド

| メソッド | 処理 |
| --- | --- |
| `stop()` | 定期処理停止、`protocol.term(io)`（AI無効化）、待機タイマー停止、シリアルクローズ |
| `isReady()` | シリアルがオープン中か |
| `initAutoOn(txFreqHz, rxFreqHz, txMode, rxMode, toneHz)` | ロック取得後、Rx周波数／モード、サテライトモードONならTx周波数／モード、およびTxトーン設定を送信（ICOMの`initAutoOnExec`相当。バンド入れ替えは行わない） |
| `autoOff()` | ロック取得後、トーンOFF（`setTone(null)`） |
| `setFreq(model, isForce)` / `setMode(model)` | ICOM同様、`state` に要求値を保持するのみ（送信は定期処理） |
| `setSatelliteMode(isOn)` | `protocol.setSplit`。完了後にRxの周波数・モードを読み取り通知（ICOMの挙動に合わせる） |

- `initAutoOn` のトーン：Txモードが FM / FM-D の場合のみトーン設定を行い、それ以外はトーンOFF（ICOMの`setupTone`と同じ条件）。
- バンド入れ替え（ICOMの`switchBandIfNeed`）：FT-991はVFO-A/Bでバンドを跨げる（Rx=430MHz帯、Tx=145MHz帯など）、FT-897もVFOごとに周波数設定できるため、**不要**。

## 4. FT-991 Protocol

### 4.1 コマンド（`TransceiverYaesuFt991CmdMaker`）

ASCII、`;`終端。マニュアル（`FT-991_CAT_OM_J.pdf` p.2〜18）で確認済み。コマンドは英字2文字＋固定桁数の数字パラメータ＋`;`。

| 論理操作 | コマンド | 備考 |
| --- | --- | --- |
| Rx周波数設定 | `FA` + 9桁Hz + `;`（例：`FA145800000;`） | VFO-A。範囲 30kHz〜470MHz。範囲外は送信せず警告ログ |
| Tx周波数設定 | `FB` + 9桁Hz + `;` | VFO-B。範囲は同上 |
| Rx（VFO-A）の周波数・モード読み取り | `IF;` → `IF` + 3桁(メモリCH) + 9桁(周波数) + 5桁(クラリファイア) + ... + `;`（全28文字） | 周波数（P2）とモード（P6）を1コマンドで取得できる。`FA;`/`MD0;`の2コマンドより通信量が少ない |
| Rx モード設定 | `MD0` + P2(1桁) + `;` | `MD0`はMAIN RXのみ |
| SPLIT ON / OFF | `FT3;` / `FT2;` | `FT3`=VFO-Bで送信（SPLIT）、`FT2`=VFO-Aで送信。専用の`ST`コマンドはない |
| VFO入替 | `SV;` | VFO-AとVFO-Bの内容を入れ替える |
| 送信状態読み取り | `TX;` → `TX` + P1 + `;` | P1：`0`=受信、`1`=CAT送信中、`2`=本体で送信中。`0`以外は送信中と判断 |
| AI ON / OFF | `AI1;` / `AI0;` | |
| CTCSS方式 | `CT0` + P2 + `;` | P2：`2`=CTCSS ENC、`0`=OFF |
| CTCSSトーン番号 | `CN00` + 3桁番号 + `;`（P1=`0`、P2=`0`(CTCSS)、P3=3桁） | 番号は `Constant.Transceiver.ToneFrequency` のインデックス（50種で同じ並び、`000`〜`049`）。周波数ではなく番号で指定する |

- **Setコマンドに応答はない**。エラー時のみ `?;` が返る。そのため、Setコマンドは `io.send`（応答待ちなし）で送信し、後続の `?;` 受信（`onNotify` 経由）を警告ログとして出力する。設定が反映されているかは、定期読み取り（§3.4.2.1、5周期に1回の `IF;`）で確認する。
- モードのマッピング（`TransceiverYaesuFt991CmdMaker.modeTextToCode` / `RecvParser.codeToModeText`）：

  | RST | MD | 備考 |
  | --- | --- | --- |
  | LSB / USB | `1` / `2` | |
  | CW | `3`（CW-U） | 受信時 `7`（CW-R）もCWとして扱う |
  | FM | `4` | 受信時 `B`（FM-N）もFMとして扱う |
  | AM | `5` | 受信時 `D`（AM-N）もAMとして扱う |
  | RTTY | `6`（RTTY-LSB） | 受信時 `9`（RTTY-USB）もRTTY |
  | LSB-D / USB-D / FM-D | `8` / `C` / `A` | DATA-LSB / DATA-USB / DATA-FM |
  | DV | （設定不可） | 受信時 `E`（C4FM）をDVとして通知 |

### 4.2 Tx（VFO-B）のモード・トーン設定：VFO入替方式

`MD0` はMAIN RX（VFO-A）のモードのみ設定できる（VFO-Bのモードを設定するコマンドはない）。そのため、Tx側のモード、およびトーン（`CT0`/`CN0`はVFO-A側の設定である可能性が高い。§10-9）の設定は、**VFOを入れ替えてVFO-A側で設定し、元に戻す**。

```
setMode(band="TX") / setTone(...) の処理:
  1. TX; で送信中でないことを確認（送信中なら何もせず false を返す）
  2. 入替中フラグON（AI通知を除外する期間の開始）
  3. SV;（VFO-AとVFO-Bを入替）… 入替後、VFO-A＝元のVFO-B（Tx側）
  4. MD0x;（Txモード）／ CT0x; CN00xxx;（トーン）
  5. SV;（元に戻す）… VFO-A＝元のVFO-A（Rx側）
  6. 入替中フラグOFF（一定時間（500ms）は通知除外を継続）
```

- FA/FB の周波数設定（`setFreq`）は、`FA`/`FB`で直接設定でき、VFO入替は不要。
- 入替中にAIが出力する `FA`/`FB`/`IF`/`MD0` などの通知は、RSTの操作に起因するものとして**除外**する（無線機側のダイヤル操作と誤認しない）。
- 入替中、受信周波数は一時的にVFO-B（Tx）の周波数になる（数十〜数百ms）。運用中の頻繁な入替は避けるため、**Txモード・トーンが変化したときのみ**実施する（周波数のみの更新では入替しない）。
- 入替後に `OI;`（VFO-Bの状態）を読み取り、設定したTxモードが反映されていることを確認する（確認用。実機で動作が確認できれば省略可）。

### 4.3 `init` / `term`

- `init`：`AI1;` 送信（以降、無線機側操作が自動通知される）、`FT2;`（SPLIT OFF。RSTのサテライトモードの初期状態OFFと一致させる）。
- `term`：`AI0;` 送信。
- `refreshAutoInfo`：`AI1;` を再送する（定期読み取りの周期で呼ばれる。§3.4.2.1）。
- `getTxFreqSendThresholdHz`：常に0（`FB`で直接設定でき、受信に影響しないため毎回送信）。`pollEveryCycles`：5。

### 4.4 受信フレーム

- `extractFrames`：`;` 終端で切り出す。応答待ちでないフレームは `parseNotify` で解析する。
  - 解析対象：`FA`（VFO-A周波数）、`MD0`（モード）、`IF`（VFO-A：周波数＋モード）、`?;`（エラー）。
  - 破棄：`FB`、`OI`（VFO-B）、`FT` その他。
- `readRx`：`IF;` を送信し、`IF` 応答から周波数（P2）とモード（P6）を取得する。
- **AI通知は受信直後に複数のフレームがまとまって届く**場合があるため、`;` で分割して1フレームずつ処理する。

## 5. FT-897 Protocol

### 5.1 コマンド（`TransceiverYaesuFt897CmdMaker`）

マニュアル（`ft-897d_j.pdf` p.56〜57）で確認済み。全て5バイト（DATA1〜DATA4＝P1〜P4、DATA5＝コマンド）。

| 論理操作 | バイト列 | 備考 |
| --- | --- | --- |
| 周波数設定 | `P1 P2 P3 P4 01` | BCD（10Hz単位）。`makeSetFreq(hz)`：`hz/10` を8桁BCDに（例：439.70MHz→`43 97 00 00 01`） |
| モード設定 | `P1 00 00 00 07` | P1：下表 |
| VFO切替 | `00 00 00 00 81` | トグル |
| SPLIT ON/OFF | `00 00 00 00 02` / `82` | |
| トーン方式 | `P1 00 00 00 0A` | `4A`=CTCSS ENC ON、`8A`=OFF |
| トーン周波数 | `P1 P2 P3 P4 0B` | P1P2＝送信用（BCD、0.1Hz単位）、P3P4＝受信用（同じ値を設定） |
| 周波数・モード読み取り | `00 00 00 00 03` | 応答5バイト |
| 送信ステータス読み取り | `00 00 00 00 F7` | 応答1バイト（bit7 PTT：0=送信中） |

- 周波数の丸め：`Math.round(hz / 10)` を8桁BCDへ。範囲外（30kHz未満、または470MHz超。FT-897の受信範囲の上限は470MHz）は送信せず警告ログ（FT-991と同じ範囲判定）。
- モードのマッピング：

  | RST | 送信（P1） | 受信時の読み替え |
  | --- | --- | --- |
  | LSB | `00` | `00`→LSB |
  | USB | `01` | `01`→USB |
  | CW | `02` | `02`→CW、`03`(CWR)→CW |
  | AM | `04` | `04`→AM |
  | FM | `08` | `08`→FM、`88`(FMN)→FM、`06`(WFM)→FM |
  | LSB-D / USB-D | `0A`（DIG） | `0A`→**USB-D**（※RST側で直前に設定した値がLSB-Dなら維持。§10-2） |
  | FM-D | `0C`（PKT） | `0C`→FM-D |
  | RTTY / DV | 設定不可（警告ログを出して無視） | － |

- **DIG/PKTの調査結果**（`ft-897d_j.pdf` p.17、p.45、p.47、p.49、p.52。§10-2の提案の根拠）：
  - **DIG**：デジタル運用モード。運用中の側波帯と方式は、メニュー`No-038 DIG MODE`（`RTTY-L`/`RTTY-U`/`PSK-31L`/`PSK-31U`/`USER-L`/`USER-U`、工場出荷時`RTTY-L`）で決まる。説明に「設定したモード（LSBまたはUSB）で送受信を行います」とあり、`-L`＝LSB側、`-U`＝USB側。CATの`07`でDIG（`0A`）を選んでも、LSB/USBの別は指定できない。`USER-L`/`USER-U`ではキャリアポイントを`No-039 DIG SHIFT`、周波数表示のオフセットを`No-036 DIG DISP`で調整する。データ入力レベルは`No-037 DIG GAIN`。
  - **PKT**：パケット運用モード（FM系、1200bps/9600bps）。速度はメニュー`No-073 PKT RATE`、入力レベルは`No-071 PKT 1200`/`No-072 PKT 9600`。ステップ幅はFMと同じ。
  - そのため、RSTの `USB-D` / `LSB-D` は、どちらも `DIG`（`0A`）を送信し、**側波帯は無線機のメニュー`No-038`の設定に依存する**（USB-Dを使うなら`USER-U`等の`-U`、LSB-Dを使うなら`USER-L`等の`-L`にあらかじめ設定しておく）。RSTは側波帯の不一致を検知できないため、制限事項（§9）と設定画面の注記に記載する。`FM-D` は `PKT`（`0C`）に1対1で対応する。
  - DIG受信時（無線機側で操作された場合）は側波帯を判別できないため、RSTが直前に要求したLSB-D/USB-Dを維持し、無ければUSB-Dとして扱う。
  - SPLITの前提（§10-4）の裏付け：マルチファンクション`Q.SPL`の説明に「VFO-Aをディスプレイに表示し、VFO-Bの周波数はVFO-Aより5kHz高い周波数に設定され、VFO-Aで受信VFO-Bで送信を行います」とあり、**表示中のVFOで受信し、もう一方のVFOで送信する**動作が確認できる。

### 5.2 VFO制御（Protocol内部に閉じ込める）

FT-897は「現在表示中のVFOの周波数・モードの設定／読み取り」のみが可能なため、Protocol内部に `isRxVfoDisplayed: boolean`（初期値 true：接続時に表示中のVFO＝Rx VFO）を保持する。

- `ensureVfo(io, band)`：現在の表示が目的のバンドと異なる場合、`81`（VFO切替）を送信して `isRxVfoDisplayed` を反転する。
- `setFreq/setMode(band="RX")`：`ensureVfo("RX")` → 設定。
- `setFreq/setMode(band="TX")`：**送信中（`F7`でPTT ON）でないことを確認**し、`ensureVfo("TX")` → 設定 → `ensureVfo("RX")` で**必ずRx VFOに戻す**（Rxの読み取り・ユーザー操作の対象を常にRx VFOにしておくため）。送信中の場合は設定をスキップし、`false` を返して次周期に再試行する（送信中にVFOを切り替えると、送信周波数が変わってしまうため）。
- `setTone`：Txに対する設定のため、`ensureVfo("TX")` → `0A`/`0B` → `ensureVfo("RX")`（同様に送信中はスキップ）。
- `setSplit(true)`：`02`、`setSplit(false)`：`82`。
- `readRx`：`ensureVfo("RX")` → `03`。応答5バイトを `TransceiverYaesuFt897RecvParser.parseFreqAndMode` で解析。
- `81` の送信後に応答タイムアウト等で切替が不確実になった場合や、ユーザーがVFOを手動で切り替えた場合は、次の `readRx` で前回値からバンドをまたぐ値が返る。この場合は §3.4.3 の「VFOずれ」として扱い、警告ログを出してRSTへは通知しない。自動修復は行わない（誤動作防止）。
- `init`：`82`（SPLIT OFF）を送信し、RSTのサテライトモードの初期状態（OFF）と一致させる。VFOは変更しない（表示中のVFOをRx VFOとする）。
- `refreshAutoInfo`：何もしない。`pollEveryCycles`：1（毎周期）。
- `getTxFreqSendThresholdHz`：SSB/CW/DIG系 50Hz、FM系 500Hz（§3.4.1.1）。

### 5.3 受信フレーム

- 応答は固定長（`03`=5バイト、`F7`/`E7`=1バイト）。`TransceiverYaesuSerialIo` が `expectBytes` で受け取る。
- 設定コマンドにも1バイトの応答（通常`00`）があるため、`sendAndWaitAck`（タイムアウト200ms）で応答を待ってから次のコマンドを送信する。応答がない場合も処理は継続する。
  - 経緯（2026-12-27 実機確認）：応答なし前提の実装で、受信中にもかかわらず「無線機が送信中のため…」の警告が繰り返され、Txが設定されなかった。同じログで、437.8MHzの読み取りが `4378000Hz`、`43780Hz` となっており、応答の先頭に `00` が1〜2バイト混在していた。設定コマンドの応答 `00` を、`F7`の応答（bit7=0：送信中）や`03`の応答の先頭と誤認したものと判断した。
  - `sendAndRecv` は、コマンド間隔の待機が終わってから、受信バッファのクリアと応答待ちの設定を行う（待機中に届いた前のコマンドの応答を拾わないため）。
  - 修正後の実機確認（2026-12-27、9600bps、受信のみ）：設定コマンドの応答は全て受信でき（`00`。トーンOffの2回のみ`f0`で、設定済みの値の再設定によるものと推測）、`F7`の応答は全て`ff`（受信中）、`03`の応答のずれ、警告はなかった。Tx設定1回あたり、VFOの切り替えによる受信の途切れは約0.12秒。
  - 応答が`00`以外の場合と、応答がない場合のみ、デバッグログに出力する。
- 自動通知はなく、`extractFrames` は未使用（応答待ち外の受信データは破棄）。`supportsAutoInfo=false`。

### 5.4 周波数応答の解析（`TransceiverYaesuFt897RecvParser`）

- `parseFreqAndMode(buf)`：DATA1〜DATA4をBCDとして8桁→×10Hz、DATA5をモードコード。例：`43 97 00 00 01` → 439,700,000Hz / USB。
- 不正値（BCDでない桁など）は `null` を返す。

## 6. 既存コードの変更

### 6.1 `SerialComm`（`src/main/common/SerialComm.ts`）

- フェーズ1（§11）で追加した末尾引数 `options?: { stopBits?: 1 | 2 }` を使用する（ここでは変更なし）。

### 6.2 `TransceiverSerialControllerBase`

- `openSerial(stopBits: 1 | 2 = 1)` に引数を追加し、`new SerialComm(..., { stopBits })` に渡す。

### 6.3 接続テスト（シリアル試行）へのストップビット受け渡し

接続テストは `ApiSirial.tryOpen`→IPC `openSerialPortTry`→`SerialTrialService.open`→`SerialComm` の経路で、現状ストップビットを渡していない。

- 機種定義に `stopBits` を持たせる：`AppConfigTransceiverDevice`（`src/common/model/AppConfigTransceiverModel.ts`）に `public stopBits?: 1 | 2` を追加し、`transceiver.json` のFT-991とFT-897に `"stopBits": 2` を指定する（§6.6。マニュアルでどちらもストップビット2と確認済み）。ICOMの機種は省略する。
- 機種定義はJSONを型変換するだけでインスタンス化されないため（§0.1）、クラスに初期値は書かず、**使用側で `device.stopBits ?? 1` と既定値を補う**。
- 無線機コントローラは `AppConfigUtil.findTransceiverDeviceById(makerId, transceiverId).stopBits ?? 1` を、接続テストは設定画面で取得済みの機種定義（`ApiAppConfig.getTransceiverConfig()`）の `stopBits ?? 1` を、それぞれ使用する。
- `ApiSirial.tryOpen(comName, baudRate, stopBits = 1)`、`preload.ts`（`openSerialPortTry`）、`initializeIpcEvent.ts`（`openSerialPortTry`）、`SerialTrialService.open` に `stopBits` 引数を追加（末尾・省略可）。
- `useTransceiverTestConnect.ts`：選択中の機種の `stopBits` を渡す。
- ローテータ側の呼び出し（`useRotatorTestConnect.ts`）は変更なし（既定値1）。

### 6.4 `Constant`（`src/common/Constant.ts`）

```ts
public static readonly TransceiverId = class {
  // ICOM IC-910
  static readonly ICOM_IC910 = "4";
  // YAESU FT-991 / FT-991A
  static readonly YAESU_FT991 = "2";
  // YAESU FT-897 / FT-897D
  static readonly YAESU_FT897 = "3";
};
```

- `TransceiverId` は「メーカー内で一意」な値（`transceiver.json`の`transceiverId`）であり、ICOM(`"1"`〜`"4"`)とYAESU(`"1"`〜)で数値が重複するため、**必ず `makerId` と組み合わせて判定する**（コメントに追記）。

### 6.5 `TransceiverControllerFactory`

YAESU分岐を有効化し、機種IDからProtocolを選択する。

```ts
case Constant.Transceiver.MakerId.YAESU:
  AppMainLogger.info(`YAESUの無線機が指定されました。`);
  return new TransceiverYaesuController(transceiverConfig, this.selectYaesuProtocol(transceiverConfig));
```

- `selectYaesuProtocol`：`transceiverId` が `YAESU_FT991` → `TransceiverYaesuFt991Protocol`、`YAESU_FT897` → `TransceiverYaesuFt897Protocol`、それ以外（FT-847含む）は `InvalidArgumentError`（`無効な無線機機種が指定されました。...`）。

### 6.6 機種定義 `resources/data/init-data/transceiver.json`

YAESU(`makerId=2`)の devices を以下にする。

```json
{ "transceiverId": "2", "deviceName": "FT-991 / FT-991A", "civAddress": "", "stopBits": 2 },
{ "transceiverId": "3", "deviceName": "FT-897 / FT-897D", "civAddress": "", "stopBits": 2 }
```

- FT-847（`transceiverId="1"`）は未対応のため**削除する**（§10-3で確認）。

### 6.7 設定画面（`TransceiverConn.vue` ほか）

- `TransceiverConn.vue`：CI-Vアドレス欄を `v-if="form.makerId === Constant.Transceiver.MakerId.ICOM"` で**ICOM選択時のみ表示**に変更（現状は `disabled`）。ラベル・入力欄を含む `div` ごとの出し分け。
- ボーレート選択（`BorateSelect`）はそのまま（YAESU用の選択肢は既存の `4800/9600/19200/38400` に含まれる）。CATレートの設定はユーザーが無線機のメニューと合わせる。
- 無線機側のメニュー設定の案内：設定画面に説明文（注記）を追加する（`I18nMsgs`に日英で追加）。選択中の機種に応じて表示する。
  - FT-991：`031 CAT RATE`（USBケーブル使用時。RS-232C使用時は `029 232C RATE`）をRSTのボーレートと一致させる（工場出荷時は4800bps）。
  - FT-897：`No-001 EXT MENU=ON`、`No-020 CAT/LIN/TUN=CAT`、`No-019 CAT RATE` をRSTのボーレートと一致させる。**USB-D/LSB-D（DIG）の側波帯はメニュー`No-038 DIG MODE`（USB-Dは`USER-U`等の`-U`、LSB-Dは`USER-L`等の`-L`）で決まり、RSTからは指定できない**。FM-D（PKT）の速度はメニュー`No-073 PKT RATE`で設定する。運用中はVFOの切替操作を行わない。
- `useTransceiverTestConnect.ts`、`useTransceiverCtrl.ts`、`TransceiverSetting.vue` は、CI-Vアドレスの扱いが既に「ICOMのみ」で処理されているため変更不要（確認済み）。
- `AppConfigValidator`：CI-Vアドレスは `zod.string()`（必須チェックなし）のため、YAESU選択時（空文字）でも通る。変更不要。

## 7. ログ・エラー処理

- 応答タイムアウト、`?;`エラー、VFOずれ疑い、送信中スキップは `AppMainLogger.warn`、設定・読取の流れは `debug` で出力（ICOMと同じ粒度）。
- シリアル未接続時は、ICOM同様 `fireSerialNotConnectedMsg()`（`SERIAL_NOT_CONNECTED_TRANSCEIVER`）でレンダラへ通知し定期処理を停止する。

## 8. テスト設計

`src/__tests__/main/service/transceiver/controller/yaesu/` 配下に（`TransceiverControllerFactory` は既存の配置にあわせて `controller/` 直下）、既存ICOMテストと同じ命名（`クラス名/クラス名_メソッド名.test.ts`）で追加する。

| 対象 | ケース |
| --- | --- |
| `TransceiverYaesuFt991CmdMaker` | 周波数コマンド生成（9桁ゼロ詰め、VFO-A/B）、モード変換（全RSTモード、未対応モード）、トーン番号（`ToneFrequency`の各端・範囲外） |
| `TransceiverYaesuFt991RecvParser` | `;`区切りのフレーム切り出し（分割受信、複数フレーム連結、不完全フレームの持ち越し）、`FA`/`FB`/`MD0`の解析、モード読み替え（CW-L→CW等）、エラー応答`?;` |
| `TransceiverYaesuFt897CmdMaker` | BCD変換（10Hz単位、丸め、境界値、範囲外）、モード変換、トーン周波数のBCD（0.1Hz単位）、固定コマンド（VFO切替、SPLIT等） |
| `TransceiverYaesuFt897RecvParser` | `03`応答解析（正常、BCD不正、長さ不正）、モード読み替え（`03`/`88`/`06`/`0A`/`0C`）、`F7`のPTT判定 |
| `TransceiverYaesuFt897Protocol`（IOをモック） | TX設定時にVFO切替(`81`)が「Tx→設定→Rx」の順で送られる、送信中はスキップしてfalse、`readRx`時にRx VFOへ戻る |
| `TransceiverYaesuState` | ICOM Stateと同様：`setReqRxFreqHz`/`setReqTxFreqHz`（同一値は更新しない、`isForce`）、`setReqRxMode`/`setReqTxMode`、`isRxUpdate`/`isTxUpdate`、`resetAll`。Tx送信間引きの判定（閾値未満は送信不要、閾値以上・`isForce`・前回値未設定は送信要） |
| `TransceiverYaesuController`（FakeSerialComm＋Protocolモック） | Tx周波数の送信間引き（閾値未満で送らない、閾値以上で送る、`initAutoOn`では必ず送る）、VFOずれ判定（バンドをまたぐ変化は通知しない、同一バンド内の変化は通知して待機する）、FT-991の定期読み取り周期（5周期に1回`IF;`と`AI1;`、Rx設定を送った周期は読み取らない）、起動時の応答タイムアウト |
| `TransceiverControllerFactory` | YAESU＋FT-991/FT-897→対応Controller、YAESU＋未対応機種→`InvalidArgumentError` |
| `TransceiverYaesuFt991Protocol`（IOモック） | Tx（VFO-B）のモード設定が `TX;`確認→`SV;`→`MD0x;`→`SV;` の順で送られる、送信中はスキップしてfalse、入替中のAI通知が除外される、Txモード・トーンが変化していない場合は入替しない、範囲外周波数（470MHz超）は送信しない |
| `transceiver.json` | FT-991とFT-897のみ `stopBits=2`、他は省略（1）であること（定義ファイルの内容テスト） |

フェーズ1で追加する部品（`TransceiverLock`、`TransceiverWaitTimer`、`SerialComm`のstopBits）のテストは §11.5 を参照。

- 実機確認（FT-991 / FT-897）はタスクリスト末尾の手順に従い手動で実施する（Controller本体の統合動作は実機で確認する方針）。

## 9. 制限事項（ドキュメントに記載する内容）

- FT-897：運用中にユーザーがVFOを手動で切り替えると、RSTのRx/Txの対応がずれる。RSTでの運用中はVFOの切替操作を行わない。
- FT-897：Txの周波数・モードは無線機から読み取らない（RST→無線機の一方向）。
- FT-897：送信中（PTT ON）はTx側の設定を行わない（次周期に再試行する）。
- FT-897：Tx周波数は、前回送信値から一定以上（SSB系50Hz、FM系500Hz。初期値）変化したときだけ送信する。Tx周波数の設定のたびに受信が一瞬Tx周波数へ移るため、その頻度を抑えるための措置。閾値未満の誤差は残る。
- FT-897：運用中にVFOが切り替えられ、読み取った周波数がバンドをまたいで変化した場合は「VFOずれ」とみなし、RSTへは反映しない。サテライトモードOnの場合は、書き込みも停止し、画面に通知する（§3.4.3.1）。元のVFOに戻すと通常の動作に復帰する。
- FT-897：デジタル系モードのうち、LSB-D/USB-DはDIG、FM-DはPKTに割り当てる。**DIGの側波帯（LSB/USB）は無線機のメニュー`No-038 DIG MODE`（`USER-L`/`USER-U`等）で決まり、RSTからは指定できない**。USB-Dで運用する場合は`-U`、LSB-Dの場合は`-L`にあらかじめ設定しておく（RSTは不一致を検知できない）。PKTの速度（1200/9600bps）はメニュー`No-073 PKT RATE`で設定する。RTTY/DVは設定できない。
- FT-991：AI通知を使用するため、接続中は無線機側の周波数・モード変更が自動的にRSTへ反映される。無線機の電源を入れ直すとAIがOFFになるが、5周期に1回の定期読み取りでAIを再有効化し、その間の変化も検知する（最大で約5秒の遅れ）。
- FT-991：周波数範囲は30kHz〜470MHz。1200MHz帯の衛星運用には対応できない（範囲外の周波数は設定せず、警告ログを出力する）。
- FT-991：Tx側のモード・トーンを変更する際、VFOを一時的に入れ替える（数十〜数百ms）。この間、受信周波数が一時的に変わる。送信中は入れ替えを行わない。

## 10. 確認事項（実装前・実装中に確認する項目）

| # | 内容 | 推奨 | 確認方法 |
| --- | --- | --- | --- |
| 1 | ~~FT-991のCATコマンド仕様の最終確認~~ **確認済み**（`FT-991_CAT_OM_J.pdf`）。SPLITは`ST`ではなく`FT2;`/`FT3;`、トーンは`CT0`＋`CN0`（番号指定）、ストップビット2、AIの対象は`FA`/`FB`/`MD`/`IF`/`OI`等、Setに応答なし（エラー時`?;`）。VFO-Bのモードは直接設定できず`SV;`入替が必要。本書§4に反映済み | － | － |
| 2 | FT-897のUSB-D/LSB-D→DIG、FM-D→PKT の割り当てでよいか。DIG受信時の読み替え先 | **確認済み・承認済み**：LSB-D/USB-D→DIG、FM-D→PKT。DIG受信はRSTが直前に要求したLSB-D/USB-Dを維持し、無ければUSB-D。DIGの側波帯（LSB/USB）は無線機のメニュー`No-038 DIG MODE`（`-L`/`-U`）で決まりCATでは指定できないため、事前にメニューを設定する旨を注記する。調査結果は §5.1 の「DIG/PKTの調査結果」を参照 | 承認後、実機で確認 |
| 3 | ~~`transceiver.json` の FT-847 を一覧から削除してよいか~~ **確認済み：削除する**（未対応のため、選択するとエラーになる。ユーザー確認済み） | － | － |
| 4 | FT-897：SPLIT ON時、表示中のVFOで受信・もう一方のVFOで送信されるか | その前提で設計 | 実機で確認 |
| 5 | FT-897：セット系コマンドの応答の有無、コマンド間の必要間隔、`03`応答時間 | **確認済み：応答あり（1バイト、通常`00`）。応答を待つ方式に変更**（§5.3）。設定コマンドの応答タイムアウト200ms、間隔50ms、読み取りのタイムアウト300ms | 実機で確認済み（2026-12-27） |
| 6 | FT-991：RSTがCATで設定した周波数・モードがAIで通知として戻ってくるか | 戻る前提で、500ms間の同一値通知を無視 | 実機で確認（戻らなければ除外処理を削除） |
| 7 | FT-897：VFO切替(`81`)後の表示反映までの待ち時間 | 50ms | 実機で確認 |
| 8 | FT-991：`FT3;`（SPLIT）で、受信がVFO-A、送信がVFO-Bの周波数・モードになるか | その前提で設計 | 実機で確認 |
| 9 | FT-991：`CT0`/`CN0` は、VFO-A（MAIN）の設定として扱われるか。VFO-B側のトーンを設定するには`SV;`入替が必要か | 入替が必要な前提で設計（§4.2）。不要と分かれば入替を省略 | 実機で確認（入替なしで設定した後、SPLIT送信時にトーンが付くか） |
| 10 | FT-991：`SV;`入替中の受信音への影響、入替に必要な時間（コマンド間隔）、`SV;`2回でVFO-A/Bの内容（周波数・モード・トーン）が完全に元に戻るか | 間隔50ms、AI通知除外500ms | 実機で確認（値は定数化） |
| 11 | FT-991：Setコマンドの後、AIでRST自身の設定が通知されるか（§3.4.2） | 通知される前提で除外 | 実機で確認 |
| 12 | FT-991：1200MHz帯（範囲外）の扱い | 設定せず警告ログ | 仕様どおり（470MHzまで）。必要ならUIで警告表示を検討（今回の対象外） |
| 13 | FT-897：Tx周波数の送信間引きの閾値（§3.4.1.1）。VFO切替による受信の途切れが運用上許容できるか | SSB/CW/DIG系 50Hz、FM系 500Hz | 実機で、ドップラー補正中の受信音と、閾値による周波数誤差を確認して調整（定数化） |
| 14 | FT-991：定期読み取りの周期（§3.4.2.1） | 5周期に1回 | 実機で、電源の入れ直し後にAIが再有効化されること、CATの負荷を確認 |
| 15 | VFOずれ判定（§3.4.3）が、通常のダイヤル操作（同一バンド内）を誤って除外しないこと | アマチュアバンドの区分が変わった場合のみVFOずれとする | 実機で、VFOの手動切替とダイヤル操作の両方を確認 |
| 16 | FT-897：SPLITで送信中に、`03` がRx VFOとTx VFOのどちらの周波数を返すか（§3.4.3.1） | どちらでも誤検知しない設計（`F7` で送信中を除外） | 実機で確認（ダミーロード） |
| 17 | FT-897：書き込み前の読み取りの追加後も、制御間隔（0.5秒）内に1周期の処理が収まるか（§3.4.3.1） | 収まる見込み。超えた場合は次の周期がスキップされる | 実機で、Rx・Txを同時に設定する周期のログの時刻を確認 |

## 11. フェーズ1：現状のリファクタリング

**目的**：YAESU追加の前に、ICOMコントローラ内の汎用処理を部品として切り出し、YAESUで重複実装せずに済む状態にする。**ICOMの動作は変えない**（挙動維持のリファクタリング）。

**前提・リスク**：`TransceiverIcomController` にはユニットテストがない（State/CmdMakerの一部のみ）。そのため、リファクタリングの**前に**、実機なしで検証できる範囲のICOM特性テストを作成する（タスクリスト 1-0）。担保は、①1-0の特性テストを**変更せず**にパスさせる、②切り出す部品に単体テストを付ける、③型チェック・lintを通す、④ICOM実機で回帰確認する（1-0で確認できない項目）、の4点とする。変更は小さく分け、各ステップでビルド・テストを確認する。

**ICOM特性テストの方式（1-0）**：`SerialComm` をフェイク（`FakeSerialComm`）に差し替え、ICOM無線機の応答を模擬するシミュレータ（`IcomRadioSimulator`）を用意する。コントローラの公開メソッド（`start` / `setFreq` / `setMode` / `initAutoOn` 等）の呼び出しと、受信データの注入に対する、送信コマンド列とコールバック呼び出しを検証する。フェイクタイマーで時間経過を制御する。テスト用ヘルパーはフェーズ2のYAESUテストでも再利用する。実機でしか確認できない項目（実シリアルの挙動、機種固有の応答の癖、本体操作との干渉）は対象外とする。

### 11.1 `SerialComm`：オプション引数の追加

- コンストラクタの末尾に `options?: { stopBits?: 1 | 2 }` を追加し、`createSerialPort` の `stopBits` に反映する（省略時1）。位置引数の並びは変更しない（既存の呼び出し4か所は変更不要）。
- 接続ログにストップビットを出力する。

### 11.2 `TransceiverLock`（新規、`controller/TransceiverLock.ts`）

ICOMの `getLock` / `releaseLock` / `isProcessing` を切り出す。

```ts
export default class TransceiverLock {
  private locked = false;
  /** ロック中か（定期処理の「前回処理中」判定用） */
  public isLocked(): boolean;
  /** ロックを取得する。最大3秒（10ms間隔）待機し、タイムアウトしても警告ログを出してロックを取得する（ICOMの現状仕様どおり） */
  public async acquire(comId: number): Promise<void>;  // @synchronized()
  /** ロックを解放する */
  public release(): void;
}
```

- ICOM側：`private isProcessing` / `getLock` / `releaseLock` を削除し、`private lock = new TransceiverLock()` に置き換える。呼び出し箇所（定期処理、`initAutoOn`、`autoOff`）と `if (this.isProcessing)` を `lock.acquire` / `lock.release` / `lock.isLocked()` に変更する。

### 11.3 `TransceiverWaitTimer`（新規、`controller/TransceiverWaitTimer.ts`）

ICOMの `isWaitSendFreq` / `transceiveWaitTimer` / `startTransceiveWaitTimer` を切り出す。

```ts
export default class TransceiverWaitTimer {
  /** 送信を一時停止中か */
  public isWaiting(): boolean;
  /** 一時停止を開始する（既存のタイマーがあればクリアして再設定） */
  public start(waitMs: number): void;
  /** 一時停止を解除する（タイマーもクリア） */
  public release(): void;
}
```

- ICOM側：`isWaitSendFreq`・`transceiveWaitTimer` を削除し、`private waitTimer = new TransceiverWaitTimer()` に置き換える。
  - `startTransceiveWaitTimer(ms)` → `waitTimer.start(ms)`
  - `this.isWaitSendFreq = false`（`handleRecvData` の `03`/`04`/`1a` の各ケース）→ `waitTimer.release()`
  - `stop()` 内のタイマークリア → `waitTimer.release()`
  - 定期処理の `if (this.isWaitSendFreq)` → `if (this.waitTimer.isWaiting())`
- 挙動維持の確認点：元の実装は `isWaitSendFreq=false` にしてもタイマー自体は残る（後で満了して再度falseにするだけ）。新しい `release()` はタイマーもクリアするが、動作上の差は生じない（新しい待機は常に `start()` で既存タイマーをクリアするため）。

### 11.4 通知系ヘルパーの基底クラスへの引き上げ

ICOMの private メソッドのうち、ICOM固有でないものを基底クラスへ移す（ICOM側は削除）。

| メソッド | 移動先 | 内容 |
| --- | --- | --- |
| `fireSerialNotConnectedMsg()` | `TransceiverSerialControllerBase`（protected） | レンダラへ`SERIAL_NOT_CONNECTED_TRANSCEIVER`のトースト通知 |
| `notifyDopplerShiftWaiting()` | `TransceiverControllerBase`（protected） | `isDopplerShiftWaitingCallback(true)`の呼び出し |
| `notifyRecvTimeoutError()`（新規。`checkRecvTimeout`の「タイマー停止とシリアルクローズ以外のコールバック通知部分」） | `TransceiverControllerBase`（protected） | `freqCallback` / `modeCallback` へ `SYSTEM_TRANSCEIVER_SERIAL_RECV_TIMEOUT` の失敗を通知 |

- ICOMの `checkRecvTimeout` は、タイマー停止・シリアルクローズ後に `notifyRecvTimeoutError()` を呼ぶ形に変更する（判定ロジックはICOMに残す）。
- 基底クラスに同名のprotectedメソッドを追加するため、ICOMの同名privateメソッドは**同じ変更で必ず削除する**（残すとTypeScriptの型エラーになる）。

### 11.5 テスト（フェーズ1）

| 対象 | ケース |
| --- | --- |
| `TransceiverLock` | 取得／解放、ロック中の再取得は解放まで待つ、3秒タイムアウトでも警告して取得できる（フェイクタイマー）、`isLocked()` |
| `TransceiverWaitTimer` | `start`で待機状態になり指定時間後に解除される、再`start`でタイマーが延長される、`release`で即時解除（フェイクタイマー） |
| `SerialComm` | `stopBits`の既定値1、指定値2が`SerialPort`に渡される（`serialport`をモック） |

### 11.6 フェーズ1の完了条件

- `npm run test`、型チェック（`npm run ts`）、lintがエラーなく通る。
- ICOM実機（IC-910/IC-9700等、あれば）で、接続、Rx/Tx周波数・モード設定、無線機側ダイヤル操作後の待機と再開、AutoOn/Off（トーン含む）が、リファクタリング前と同等に動作する。ICOM実機がない場合は、完了条件を満たしたうえでユーザー報告での確認とする旨を、PR説明に明記する。

## 12. 運用モード選択肢の機種別表示

**目的**：無線機の機種によって、設定できる運用モードや、実際に無線機へ送られるモードが異なる（FT-897：USB-D/LSB-DはDIG、FM-DはPKT、RTTY不可 等）。そこで、衛星設定・メイン画面の運用モード選択肢を、選択中の無線機に応じて**絞り込み、表示ラベルを切り替える**。

### 12.1 方針

- **保存値は変更しない**。衛星設定には従来どおりRST共通のモード名（`USB-D` など）を保存する。既存データの移行は不要。変更するのは画面の**選択肢**と**表示ラベル**のみ。
- 機種定義（`transceiver.json`）に、使えるモードと表示ラベルを持たせる（データ駆動）。ICOMなど定義がない機種は、従来どおり（DV以外の全モード、ラベルなし）とする。
- DIGの側波帯（`No-038 DIG MODE`依存）など、表示では解決できない制約は、設定画面の注記（`I18nMsgs`）で案内する（§6.7）。

### 12.2 機種定義の追加項目（`AppConfigTransceiverDevice`）

```ts
// 使用できる運用モード（RSTのモード名）。省略時は従来どおり全モード（DVを除く）
public supportedModes?: string[];
// 運用モードの表示ラベル（キー：RSTのモード名、値：選択肢に表示する文字列）。省略したモードはモード名をそのまま表示
public modeLabels?: Record<string, string>;
// 運用モードの選択後の表示にも、modeLabelsのラベルを使うか（省略時は使わず、モード名のみを表示）
public showModeLabelInSelection?: boolean;
```

`transceiver.json` の設定例：

| 機種 | supportedModes | modeLabels |
| --- | --- | --- |
| ICOM各機種 | 省略（従来どおり） | 省略 |
| FT-991 / FT-991A | `LSB` `USB` `CW` `AM` `FM` `RTTY` `LSB-D` `USB-D` `FM-D` | `LSB-D`→`LSB-D(DATA-LSB)`、`USB-D`→`USB-D(DATA-USB)`、`FM-D`→`FM-D(DATA-FM)` |
| FT-897 / FT-897D | `LSB` `USB` `CW` `AM` `FM` `LSB-D` `USB-D` `FM-D` | `LSB-D`→`LSB-D(DIG)`、`USB-D`→`USB-D(DIG)`、`FM-D`→`FM-D(PKT)` |

- `supportedModes` / `modeLabels` のキー・値は `Constant.Transceiver.OpeMode` の値と一致している必要がある（定義ファイルの内容テストで検証する）。
- DV は、従来どおり選択肢に出さない（無線機からの受信時のみ設定される）。

### 12.3 画面（`OpeModeSelect.vue`）

- `OpeModeSelect` は、選択中の無線機の機種定義（`ApiAppConfig.getAppConfig()` の `transceiver.makerId`/`transceiverId` ＋ `ApiAppConfig.getTransceiverConfig()`）を取得し、選択肢を組み立てる。無線機が未設定の場合は、従来どおりの全モード（DVを除く）・ラベルなしとする。
- 選択肢の組み立ては、画面から切り離した純粋関数 `OpeModeItemsUtil.buildItems(device)`（`src/renderer/common/util/`）に実装し、単体テストできるようにする。
  - 返す項目：`{ title: ラベル, value: RSTのモード名 }`。
  - `supportedModes` が指定されている場合は、その順序・内容のみ。
  - **保存済みの値が `supportedModes` に含まれない場合**（例：以前の設定でRTTYを保存、別の機種に切り替えた）の扱い：Vuetify 3.12 の `v-select` は、選択肢にない値も、その値そのものを項目として構築して表示する（`composables/list-items.js` の `transformIn`、「Not an existing item, construct it from the model」）ことを確認した。そのため、選択肢には追加しない（保存値は変更しない）。
  - **DV（無線機からの受信時のみ設定される値）は、この扱いの対象外**とし、従来どおりの表示を維持する（ICOMの表示を変えないため）。
- 幅が狭い画面（メイン画面の `TransceiverCtrl`）でも崩れないよう、**ドロップダウンの一覧のみ括弧付きのラベル**を表示し、選択後の表示（`v-select` の `#selection` スロット）は、RSTのモード名（`USB-D`）のみとする。ただし、`showModeLabelInSelection` が `true` の機種（FT-897のみ）は、実機確認での要望により、選択後の表示も括弧付きのラベル（`USB-D(DIG)`、`FM-D(PKT)` など）とする（FT-991はラベルが長いため、対象外）。欄の幅が狭い画面（衛星設定ダイアログ）では、ラベルが折り返さないように、ラベル表示時のみ文字と余白を小さくする。衛星設定ダイアログ（`SatelliteInfoEditorDialog`）も同じ `OpeModeSelect` を使うため、同じ挙動となる。
- 無線機の設定を変更した後（`TransceiverSetting` のOK後）に、選択肢が更新されるよう、機種定義の取得は共有のリアクティブ状態（composable `useCurrentTransceiverDevice`）に持たせ、設定保存時に再読込する。再読込の呼び出し箇所は実装時に確認する。

### 12.4 テスト

| 対象 | ケース |
| --- | --- |
| `OpeModeItemsUtil.buildItems` | 機種定義なし（全モード、DV除外。従来と同じ選択肢になること）、`supportedModes`指定（絞り込みと順序）、`modeLabels`指定（title切替、valueは不変）、保存済みの値が非対応の場合の扱い（§12.3の確認結果に従う）、DVが選択肢に追加されないこと、空文字（未設定）の値 |
| `OpeModeItemsUtil.getSelectionText` | `showModeLabelInSelection`が`true`の場合のみラベルを返すこと、省略時・機種定義なし・ラベルのないモードはモード名を返すこと |
| `transceiver.json` | `showModeLabelInSelection`がFT-897のみ`true`であること、`supportedModes`/`modeLabels`の値が`Constant.Transceiver.OpeMode`に存在すること、`modeLabels`のキーが`supportedModes`に含まれること |


## 13. ドキュメント更新（`/doc`）

- `doc/10_アーキテクチャ/10_アーキテクチャ.md`：無線機制御の構成図に YAESU コントローラ（Protocol構成）を追加（罫線図は全角文字でずれないよう調整）。
- `doc/30_画面設計/G4-1_無線機設定（接続設定タブ）.md`：CI-Vアドレス欄は「ICOM選択時のみ表示」、YAESU選択時の機種リスト、無線機メニューのCATレート設定の注記、接続テストのストップビット（FT-991・FT-897=2）、機種別の注記（§6.7）を追記。
- 運用モード選択（`OpeModeSelect`）の機種別の絞り込み・ラベル表示（§12）を、衛星設定／メイン画面の画面設計書に追記。
- 無線機制御の仕様（YAESU）のドキュメントを `doc/` 配下に新設するか、アーキテクチャ文書に節を追加する（対象機種、Rx/Txの対応、制限事項§9）。
