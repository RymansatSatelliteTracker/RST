import AppMainLogger from "@/main/util/AppMainLogger.js";

// 終了処理の完了を待つ最大時間（ミリ秒）
// memo: 無線機の応答がない場合などに、ウィンドウが閉じられなくなることを防ぐ
const MAX_WAIT_MS = 5000;

/**
 * 終了処理の完了を待ってから、ウィンドウを閉じるためのクラス
 *
 * Electronは、closeイベントのハンドラの非同期処理を待たずにウィンドウを閉じ、アプリを終了する。
 * 無線機へのコマンド送信などが途中で打ち切られないよう、最初のcloseを取り消して終了処理を行い、完了後に改めて閉じる。
 */
export default class AppCloseGuard {
  // 終了処理を開始したか
  private isStarted = false;
  // 終了処理が終わり、ウィンドウを閉じてよいか
  private isDone = false;

  /**
   * @param onClose 終了処理
   * @param resumeClose 終了処理の後に、改めてウィンドウを閉じる（またはアプリを終了する）処理
   */
  public constructor(
    private readonly onClose: () => Promise<void>,
    private readonly resumeClose: () => void
  ) {}

  /**
   * ウィンドウのcloseイベントを処理する
   */
  public handleClose(event: { preventDefault: () => void }): void {
    if (this.isDone) {
      return;
    }

    event.preventDefault();
    // 終了処理中に、再度閉じる操作が行われた場合は、完了を待つ
    if (this.isStarted) {
      return;
    }
    this.isStarted = true;
    void this.execClose();
  }

  /**
   * 終了処理を行い、完了後（失敗、タイムアウトを含む）に、改めて閉じる
   */
  private async execClose(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        AppMainLogger.warn(`終了処理が${MAX_WAIT_MS}ms以内に完了しないため、完了を待たずに終了します。`);
        resolve();
      }, MAX_WAIT_MS);
    });

    try {
      await Promise.race([this.onClose(), timeout]);
    } catch (e) {
      AppMainLogger.error("終了処理に失敗しました。", e instanceof Error ? (e.stack ?? e.message) : String(e));
    } finally {
      clearTimeout(timer);
      this.isDone = true;
      this.resumeClose();
    }
  }
}
