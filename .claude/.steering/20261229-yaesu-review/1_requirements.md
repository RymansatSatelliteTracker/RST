# 要求内容：YAESU無線機制御のレビュー指摘への対応

レビュー：[PR #282](https://github.com/RymansatSatelliteTracker/RST/pull/282)（マージ済み。Copilotによる指摘4件）

## 概要

YAESU（FT-991、FT-897）のCAT制御で、送信中の新しい要求の消失と、停止時・送信失敗時のVFOの不整合を防ぐ。

## 指摘内容

| No  | 指摘                                                                                                   | 対象                                                  |
| --- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| 1   | 停止時に、実行中の処理を待たずに切断するため、VFOが切り替わったまま残る                                | `TransceiverYaesuController.stop`                     |
| 2   | 送信の完了時に、送信を待つ間に届いた新しい要求まで、送信済みになる                                     | `TransceiverYaesuController`、`TransceiverYaesuState` |
| 3   | FT-897：VFO切り替えの失敗を無視し、Tx用の値をRx VFOに書き込む。設定の失敗も成功として扱う              | `TransceiverYaesuFt897Protocol`                       |
| 4   | FT-991：VFO入れ替えの失敗を無視し、Tx用の値をRx側に書き込み、VFOが逆転する。設定の失敗も成功として扱う | `TransceiverYaesuFt991Protocol`                       |

指摘は、いずれもコードを確認し、妥当と判断した（再現テストは、実装時に行う）。

## 要求仕様

- 停止、再接続、設定画面の表示の後も、無線機のRx／TxのVFOが、停止前と同じ対応になっていること。
- 送信中に周波数・運用モードを変更した場合、最後に要求した値が、無線機に設定されること。
- VFOの切り替え、入れ替えに失敗した場合、Tx用の値をRx側に書き込まないこと。
- 設定コマンドの送信に失敗した場合、要求を保持し、次の周期に再送すること。
- 正常時に無線機へ送信するコマンドの内容と順序は、変わらないこと。

## 対象外

- ICOMの制御（`TransceiverIcomController`）。指摘2と同じ構造の処理があるが、本改修では変更しない（[#284](https://github.com/RymansatSatelliteTracker/RST/issues/284) で検討する）。
- アプリ終了時に、停止処理の完了を待たない不具合（[#281](https://github.com/RymansatSatelliteTracker/RST/issues/281)）。
