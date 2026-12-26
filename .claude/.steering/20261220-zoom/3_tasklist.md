# 改修タスクリスト：画面ズーム対応とレーダー canvas の高解像度化

設計は [`2_design.md`](./2_design.md) を参照。Issue：#277

## 事前確認

- [x] `setZoomFactor(0.1)` が Chromium で 10% として反映されるか確認する → 25% に制限されるため、下限と段階表を 25% からに変更し、設計書に反映した

## 実装

### A. 画面ズーム機能

- [x] A-1: `src/main/util/AppZoomUtil.ts` を新規作成する（段階表、`getNextZoomFactor`、`normalizeZoomFactor`、`getZoomAction`、`zoomIn/zoomOut/resetZoom`、`handleKeyInput`、`restoreZoom`）
- [x] A-2: `main.ts` の `createWindow()` に `before-input-event` と `did-finish-load` のハンドラを追加する
- [x] A-3: `I18nMsgs.ts` に `GCOM_MENU_VIEW`／`GCOM_MENU_ZOOM_IN`／`GCOM_MENU_ZOOM_OUT`／`GCOM_MENU_ZOOM_RESET` を追加する
- [x] A-3: `menu.ts` に「表示」メニューを追加する（Mac 以外は「ファイル」の後、Mac は「編集」の後）
- [x] A-4: `AppWindowUtil.ts` に `saveZoomFactor`／`getZoomFactor` を追加する

### B. レーダー canvas の devicePixelRatio 対応

- [x] B-1: `Radar/useDevicePixelRatio.ts` を新規作成する
- [x] B-2: `CanvasUtil.ts` に `setupHiDpiCanvas()` を追加する
- [x] B-3: `Radar.vue` の canvas の属性バインドを style 指定に変更し、`dpr` を各フックに渡す
- [x] B-4: `useDrawRadar.ts` を dpr 対応にする（`watch(dpr)` で再描画）
- [x] B-4: `useDrawAntennaPosition.ts` を dpr 対応にする（`watch([position, dpr])`、`flush: "post"`）
- [x] B-4: `useDrawSatPass.ts` を dpr 対応にする（`watch(dpr)` で強制再描画）
- [x] B-4: 3ファイルの `clearRect(0, 0, 300, 300)` を `clearRect(0, 0, radius * 2, radius * 2)` に変更する

## 単体テスト

- [x] `src/__tests__/main/util/AppZoomUtil.test.ts` を追加する
- [x] `src/__tests__/renderer/util/CanvasUtil.test.ts` に `setupHiDpiCanvas` のテストを追加する
- [x] `src/__tests__/renderer/components/organisms/Radar/useDevicePixelRatio.test.ts` を追加する
- [x] 既存テストへの影響を確認する（`npm run test`：91ファイル 918テストすべて成功）

## ドキュメント

- [x] `doc/30_画面設計/G2_メイン.md` に「表示」メニュー・ズーム機能、レーダーの高解像度描画を追記する
- [x] `doc/10_アーキテクチャ/10_アーキテクチャ.md` にメニュー構成の記載があるか確認し、あれば追記する → 記載なしのため変更なし

## 検証

- [x] `npm run test` で本改修による失敗がないこと
- [x] 型チェック（`tsc --noEmit`、`vue-tsc --noEmit`）と ESLint が通ること
- [ ] 実機：Ctrl +／−／0（US・JIS配列、テンキー）とメニュー操作で拡大・縮小・リセットできること（`sendInputEvent` とメニューの click による自動確認は済み。実キーボードでの確認が残り）
- [x] 実機：上限（150%）・下限（25%）で止まること（自動確認）
- [ ] 実機：再起動後に倍率が復元されること（保存と再読み込み後の復元は自動確認済み。再起動での確認が残り）
- [ ] 実機：倍率 25%／50%／100%／125%／150% で、ホーム画面と各設定ダイアログが操作できること
- [ ] 実機：各倍率と OS 表示スケール 150% で、レーダー・軌道・アンテナ向きがくっきり表示され、倍率変更直後も描き直されること
- [ ] 実機：各倍率でレーダーをダブルクリックし、意図した方位・仰角が指定されること
- [ ] 実機：言語切替で「表示」メニューの文言が切り替わること
- [ ] 実機（Mac がある場合）：Cmd +／−／0 が二重に実行されないこと
- [x] `npm run test:e2e` で既存の E2E テストが成功すること（19件すべて成功）
