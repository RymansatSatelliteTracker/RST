# 改修タスクリスト：SPLIT運用への対応

設計は [`2_design.md`](./2_design.md) を参照。

## フェーズ0：着手前の確認

- [x] 0-1. `2_design.md`「1. 確認事項」のNo.1〜7の回答を得て、設計に反映する（2027-01-01）
- [ ] 0-2. IC-9100の `1C 00`（送信状態の取得）を、マニュアルの未確認ページまたは実機で確認する。使えない場合は、対応機種を見直す
- [ ] 0-3. 実装の許可を得る（フェーズ1〜7は許可済み。フェーズ8は未）

## フェーズ1：モードの受け渡し（動作は変えない）

- [x] 1-1. `SatelliteModeType` を定義し、`ApiTransceiver`、`preload.ts`、`initializeIpcEvent.ts`、`TransceiverService`、`TransceiverControllerBase` の引数をモードに変更する
- [x] 1-2. `TransceiverIcomState`、`TransceiverYaesuState` の `isSatelliteMode` をモードに変更し、「SATELLITEか」と「RxとTxを別々に扱うか」の判定を用意する
- [x] 1-3. 既存の単体テストを新しい引数に合わせ、SATELLITE/Offの動作が変わらないことを確認する

## フェーズ2：衛星設定

- [x] 2-1. `AppConfigSatellite`、`DefaultSatelliteType`、`DefaultSatelliteUtil` に `enableSplitMode` を追加する（未定義はfalse）
- [x] 2-2. `SatelliteInfoEditorDialog` のサテライトモードの有効チェックボックスを、「Off / SATELLITE / SPLIT」の3択に置き換え、保存する項目（`enableSatelliteMode`、`enableSplitMode`）と相互に変換する
- [x] 2-3. 入力チェック（上り/下りの必須、同一バンド）を追加する
- [x] 2-4. `ActiveSatServiceHub` の無線設定に `splitMode` を追加する
- [x] 2-5. `I18nMsgs` に文言（日/英）を追加する
- [x] 2-6. 単体テスト：入力チェック、3択と保存項目の変換（両方trueの場合を含む）、既存の設定ファイルの読み込み

## フェーズ3：メイン画面

- [x] 3-1. `CycleButton`：SPLITをOnの色で表示する
- [x] 3-2. `useTransceiverCtrl`：`isTxRxSeparated` を追加し、設計3.1の表に従って置き換える
- [x] 3-3. `useTransceiverCtrl`：`satelliteMode` の変更を契機に無線機へ設定し、失敗時はOffに戻す
- [x] 3-4. `changeSatelliteMode`：バンドが異なる場合の処理（Auto On中はSPLITを飛ばして通知、Auto Off中はTxをRxにそろえる）
- [x] 3-5. `TransceiverSyncCoordinator`、`TransceiverModeStateResolver`：SPLITでは同期しない
- [x] 3-6. `TransceiverModeCoordinator`：Auto開始時に、衛星設定からSPLITを設定する
- [x] 3-7. `TransceiverRecvFreqResolver`：SPLITでは、Rxの基準周波数のみを更新する
- [x] 3-8. SPLITでは、ダイヤル操作後の固定側（Tx）の再送信を行わない
- [x] 3-9. 単体テスト：同期の停止、補正の方向（Rx/Txが逆）、固定モードごとの補正、Rx操作時のTxの維持、Auto開始、設定の失敗

## フェーズ4：ICOM

- [x] 4-1. `TransceiverIcomCmdMaker`：SPLIT On/Off、VFO Bの選択、非選択VFOの周波数・運用モード、送信状態の取得を追加する
- [x] 4-2. `TransceiverIcomRecvParser`、`dispatchRecvData`：送信状態の応答（`1C 00`）を追加する
- [x] 4-3. 機種ごとの差（SPLIT対応の有無、非選択VFOへの直接書き込み）の判定を追加し、非対応機種では失敗を返す（通知は、フェーズ3で追加した画面側の処理が行う）
- [x] 4-4. `setSatelliteMode`：設計4.2の手順でモードを切り替える（ロックの取得、バンドの入れ替え、失敗時の復帰を含む）。フェーズ1で入れた、SPLITを失敗として返す仮の処理を置き換える
- [x] 4-5. `initTranceiver`：対応機種でSPLIT Offを送信する
- [x] 4-6. 定期処理：設計4.3のSPLIT用の処理を追加する（送信中の保留、VFO Aへの復帰の再試行、IC-9100のTxの間引き）
- [x] 4-7. 受信データを、SPLITではRxとして扱い、送信中は無視する
- [x] 4-8. `initAutoOn`、`autoOff`：SPLITのVFO A/Bの設定、トーンに対応する
- [x] 4-9. `IcomRadioSimulator` を拡張し、単体テストを追加する（IC-9700、IC-9100、非対応機種）

## フェーズ5：YAESU

- [x] 5-1. `setSatelliteMode`：SPLITに対応する（SATELLITE⇔SPLITの切り替えを含む）。フェーズ1で入れた、SPLITを失敗として返す仮の処理を置き換える
- [x] 5-2. FT-897：同一バンドでのVFOずれの検知・復帰の判定を追加する
- [x] 5-3. FT-897：SPLITでは、送信中に読み取りを行わない
- [ ] 5-4. FT-991：送信中の自動通知でRxを上書きしない（実機確認の結果に応じて対応）。Txの通知（`FB`）は既に破棄しているため、実機確認まで保留
- [x] 5-5. 単体テストを追加する

## フェーズ6：アプリ終了

- [x] 6-1. `main.ts`：終了時にモードをOffにし、Todoを削除する
- [x] 6-2. 終了処理の途中でプロセスが終了しないかを確認し、必要な場合は完了を待つ処理にする

## フェーズ7：ドキュメント

- [x] 7-1. ICOM、YAESUの機能設計を更新する
- [x] 7-2. G2、G3-1の画面設計を更新する
- [x] 7-3. 利用者向けの説明を作成する（SPLITの使い方、対応機種、外部ソフトとの分担、PTTの接続方法、設計8.1・8.2の制限事項）

## フェーズ8：検証

- [ ] 8-1. 型チェック、Lint、全ユニットテスト
- [ ] 8-2. E2Eテスト（SPLITの追加分と、既存の `beacon.test.ts`）
- [ ] 8-3. 実機確認：IC-9700（設計6.2、手順は `e2e-test.md`）
  - [x] 実機のログで見つかった不具合の修正：Auto ON中に送信し受信に戻ると、送信前と同じRxの通知をダイヤル操作とみなし、Rxの基準周波数がずれる（IC-9700。15秒の送信で約617Hz）
  - [x] 実機のテスト（C-34）で見つかった不具合の修正：SATELLITEからSPLITにすると、TxをそろえたあとにRxだけが通常のVFOの値に変わり、RxとTxが一致しない（IC-9700）
  - [x] PR #290 のレビュー指摘の修正：接続時のSPLIT Offに応答がない場合の再試行、SPLITを解除できない場合はSATELLITEにしない、送信状態が不明の場合はSPLITを解除しない
  - [x] SPLITで送信したまま、サテライトモードがOffの衛星でAuto ONにすると、送信中にRxの周波数を書き込む問題の修正（コードの確認で発見）
  - [x] PR #290 の2回目のレビュー指摘の修正：切断時にSPLITを解除できない、SPLITの解除の保留中のAuto OFFで送信中に書き込む、SATELLITEのまま接続するとSPLITの解除の再試行が続く、SATELLITEの開始に失敗してもAuto ONの表示が残る、macOSでの終了テスト、間引いたTx周波数が運用モードの変更時に送信されない（IC-9100。FT-897も同様）
  - [x] 実機のテストで見つかった不具合の修正：SPLIT、SATELLITEのまま無線機設定の画面を開くと、無線機はOffになるが、メイン画面のモードが残る（画面もOffに戻す）
  - [x] Auto ONのまま、無線機設定の画面を開く、または衛星を切り替えると、Autoの停止処理が行われず、無線機のトーンがONのまま残る問題の修正（コードの確認で発見）
  - [x] PR #290 の3回目のレビュー指摘の修正：送信中にSPLITをOffにすると保留後も送信が続く、トーンのOffに失敗しても再試行しない（3回で諦めて、SPLITのOffを優先する）、SATELLITEかを取得できない場合にOffとみなす
  - [ ] 上記の修正後の確認（IC-9700）：トーンを設定した衛星でAuto ONにし、無線機設定の画面を開く、または衛星を切り替えると、無線機のトーンがOffになること
  - [ ] 2回目のレビュー指摘の修正後の確認（IC-9700）：SPLITのまま無線機設定の画面を開くと、無線機のSPLITが解除され、メイン画面もOffに戻ること、無線機がSATELLITEのままRSTを起動するとSATELLITEが解除され、SATELLITEの衛星でAuto ONにできること、SPLITで送信したままOffにしてAuto OFFにしても送信周波数が変わらず、受信に戻るとSPLITとトーンが解除されること
  - [ ] 上記の修正後の再確認：I-03、I-06、I-07、C-32、C-36と、SPLITで送信したまま、SATELLITEの衛星でAuto ONにした場合（Offに戻り、通知されること）、Offの衛星でAuto ONにした場合（送信周波数が変わらず、受信に戻るとSPLITが解除され、Rxが設定されること）
- [ ] 8-4. 実機確認：IC-9100（設計6.2、VFO切り替え中の送信開始の影響を含む）
- [ ] 8-5. 実機確認：FT-991/991A、FT-897/897D（設計6.2、FT-897の手順は `e2e-test.md`）
- [ ] 8-6. APRSの送受信の評価（issue #12）

## フェーズ9：4回目のレビュー指摘と、同じ原因の問題の修正（設計10章）

実装は許可後に行う。9-1〜9-4はメイン側、9-5〜9-7は画面側で、メイン側から進める（画面側に不備があっても、無線機の後始末が保証されるようにするため）。

- [x] 9-1. 組み合わせのテスト（設計10.7）を先に追加し、No.2〜12が現在のコードで失敗することを確認する
- [x] 9-2. ICOM：`start`、`stop` と各操作を、YAESUと同じ構造にする（設計10.5(1)）
- [x] 9-3. ICOM、YAESU：`stop` で、トーンOff→モードOff→切断の順に後始末を行う。`main.ts` の重複する処理を削除する（設計10.5(2)）
- [x] 9-4. YAESU：「変更なし」の判定をロックの取得後に移す。ICOM：SATELLITE On/Offの結果を確認する（設計10.5(3)）
- [x] 9-5. 画面：世代番号で、実行中の周波数の更新を無効にし、待機時間による回避を削除する（設計10.6(4)）
- [x] 9-6. 画面：切り替えの処理を1つずつ行い、停止の要求で、実行中のAutoの開始を取り消す（設計10.6(5)）
- [x] 9-7. CycleButton：重複する通知を削除し、コンポーネントのテストを追加する（設計10.6(6)）
- [x] 9-8. 設計10.4の規則で、PRの差分全体を見直す（ロックの外での判定、結果を確認していない送信、awaitの後の書き込み）
- [x] 9-9. 型チェック、Lint、全ユニットテスト、E2Eテスト
- [x] 9-10. 機能設計（ICOM、YAESU）、画面設計（G2、G4）、マニュアルを更新する
- [ ] 9-11. 実機確認（IC-9700、FT-897）：Auto Onのままアプリを終了・設定画面を開いたときに、SPLIT、SATELLITE、トーンがOffになること。接続直後にSPLITにできること。Autoの開始直後に設定画面を開く・衛星を切り替えると、Autoが始まらないこと。Auto Offの後に周波数が動かないこと
