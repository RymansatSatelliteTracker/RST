/**
 * モードの切り替え（Autoの開始・停止、サテライトモードの変更など）を、要求された順に1つずつ行うためのクラス
 *
 * 切り替えは複数のAPIの応答を待つため、同時に行うと、画面と無線機に複数の設定が混ざってしまう。
 * memo: 処理の中から run を呼んで完了を待つと、互いに待ち合って止まるため、処理の中では呼ばないこと。
 */
export default class TransceiverTransitionQueue {
  /** 最後に要求された処理 */
  private last: Promise<unknown> = Promise.resolve();

  /**
   * 先に要求された処理の完了を待ってから、処理を行う
   * @param task 処理
   * @returns 処理の結果
   */
  public run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.last.then(task);
    // 失敗しても、次の処理を行えるようにする（失敗は、呼び出し元に通知される）
    this.last = result.catch(() => {});
    return result;
  }
}
