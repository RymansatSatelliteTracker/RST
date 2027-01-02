# 要求内容：E2Eテストのウィンドウ非表示（ヘッドレス）実行

出典：[Issue #291](https://github.com/RymansatSatelliteTracker/RST/issues/291)

## 概要

E2Eテスト（Playwright）を、アプリのウィンドウを画面に表示せずに実行できるようにする。

## 現状

- `npm run test:e2e` を実行すると、テストごとにRSTのウィンドウが表示される。
- `playwright.config.ts` の `headless: true` はブラウザ起動用の設定で、`_electron.launch()` には効かない。
- `src/main/main.ts` の `new BrowserWindow` に `show` の指定がないため、ウィンドウが必ず表示される。

## 要求仕様

1. E2Eテストは、既定でウィンドウを表示せずに実行する。
2. デバッグ用に、ウィンドウを表示して実行することもできる。
3. 通常の起動（製品版、`npm run app:dev`）の動作は変更しない。

## 完了条件

- `npm run test:e2e` で、ウィンドウが表示されずに全てのテストが成功する。
- 表示ありの指定をすると、ウィンドウが表示される（`--headed`）。
- 通常の起動では、これまで通りウィンドウが表示され、最大化の状態も復元される。

## 対象外

- テストの並列化（`workers: 1` は変更しない）
- CIのOSの変更（現在の `windows-latest` のまま）
- ネイティブのダイアログ（ファイル選択など）を使う操作のE2Eテスト
