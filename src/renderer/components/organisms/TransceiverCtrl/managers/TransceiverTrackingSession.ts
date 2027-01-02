/**
 * 追尾（ドップラーシフト補正による周波数の更新）の有効期間を管理するクラス
 *
 * 周波数の更新はAPIの応答を待つため、途中でAutoの停止などが行われると、古い計算結果が後から画面と無線機に反映されてしまう。
 * 処理の開始時に有効期間を控え、待った後に、まだ有効かを確認することで、古い結果を破棄する。
 */
export default class TransceiverTrackingSession {
  /** 現在の有効期間の番号 */
  private currentId = 0;

  /**
   * 実行中の処理を無効にし、新しい有効期間を開始する
   */
  public renew(): void {
    this.currentId += 1;
  }

  /**
   * 現在の有効期間を控える
   * @returns 呼び出した時点の有効期間が続いている場合にtrueを返す関数
   */
  public capture(): () => boolean {
    const id = this.currentId;
    return () => id === this.currentId;
  }
}
