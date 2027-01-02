import AppMainLogger from "@/main/util/AppMainLogger.js";

/**
 * 後始末の段階
 */
export type CleanupStep = {
  // 段階の名称（ログ出力用）
  name: string;
  run: () => unknown;
};

/**
 * 後始末（切断、アプリの終了など）のユーティリティ
 */
export default class CleanupUtil {
  /**
   * 後始末の各段階を、順に行う
   * 途中の段階でエラーが起きた場合も、ログに記録して、残りの段階を必ず行う。
   */
  public static async runSteps(steps: CleanupStep[]): Promise<void> {
    for (const step of steps) {
      try {
        await step.run();
      } catch (e) {
        AppMainLogger.error(`後始末に失敗しました。${step.name} ${String(e)}`);
      }
    }
  }
}
