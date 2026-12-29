# 改修タスクリスト：開発環境の版の固定、セットアップの自動化、CIの追加

設計は [`2_design.md`](./2_design.md) を参照。

## 1. 版の固定

- [x] `.node-version` を `22.24.0` にする
- [x] `package.json` に `devEngines` を追加する
- [x] `package-lock.json` に意図しない差分が出ないことを確認する

## 2. セットアップスクリプト

- [x] `scripts/setup.ps1` を作成する（BOM付き UTF-8）
- [x] `scripts/setup.sh` を作成する（LF）

## 3. CI

- [x] `.github/workflows/ci.yml` を作成する（`static`、`unit`、`e2e` の3ジョブを並列実行）
- [x] `ci.yml`：E2Eの失敗時に `test-results` を Artifacts に保存する
- [x] `beacon.test.ts`：選択値の読み取り先を修正する（実装時に追加。既存のテストの不備のため）

## 4. ドキュメント

- [x] `README.md`：環境構築の手順、版の更新方法、`EBADDEVENGINES` の対処を記載する
- [x] `CLAUDE.md`：Volta の記載を fnm に変更する

## 5. 検証（ローカル）

- [x] 版が一致する場合に、`npm ci`、`npm run` が成功すること
- [x] Node.js の版が異なる場合に、`EBADDEVENGINES` で止まること
- [x] npm の版が異なる場合に、`EBADDEVENGINES` で止まること
- [x] `setup.ps1` で環境を構築できること。2回実行しても、設定が重複して追記されないこと
- [x] 固定した版で、Lint、型チェック、全ユニットテスト、E2Eテストが成功すること

## 6. 検証（ユーザー、メンバーの作業）

- [ ] PR を作成し、CI の3ジョブが成功すること
- [ ] Mac で `setup.sh` により環境を構築できること
- [ ] fnm が入っていない Windows PC で、`setup.ps1` により環境を構築できること
- [ ] マージ前に、セットアップの再実行が必要なことをメンバーへ周知する
