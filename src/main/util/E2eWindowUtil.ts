/**
 * E2Eテスト用の、ウィンドウの表示に関するユーティリティクラス
 */
export default class E2eWindowUtil {
  /**
   * ウィンドウを表示せずに起動するかを判定する
   * MEMO: 環境変数 RST_E2E_HEADLESS だけが環境に残っていた場合に、通常の起動でウィンドウが表示されなくなるのを防ぐため、
   *       E2Eテストからの起動（RST_E2E_USER_DATA_DIR の指定あり）であることも条件とする。
   * @returns true：表示しない（E2Eテストのみ）、false：表示する
   */
  public static isHeadless(): boolean {
    return process.env.RST_E2E_HEADLESS === "1" && !!process.env.RST_E2E_USER_DATA_DIR;
  }
}
