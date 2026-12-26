import EnvUtil from "@/common/util/EnvUtil.js";
import AppWindowUtil from "@/main/util/AppWindowUtil.js";
import type { Input, WebContents } from "electron";

/**
 * ズーム操作の種類
 */
export type ZoomAction = "in" | "out" | "reset";

// 倍率の段階（Chrome準拠）
// MEMO: Chromiumは25%未満の倍率を25%として表示するため、下限は25%とする
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
// 倍率の下限
export const ZOOM_MIN = ZOOM_STEPS[0];
// 倍率の上限
export const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];
// 倍率の初期値
export const ZOOM_DEFAULT = 1.0;

// 倍率の比較時に許容する誤差
const EPSILON = 0.001;

/**
 * 画面のズーム（拡大・縮小）関係のユーティリティクラス
 */
export default class AppZoomUtil {
  /**
   * 倍率の段階表から、次の倍率を取得する
   * @param current 現在の倍率
   * @param direction 拡大（in）／縮小（out）
   * @returns 次の倍率（上限・下限の場合は現在の倍率）
   */
  public static getNextZoomFactor(current: number, direction: "in" | "out"): number {
    if (direction === "in") {
      // 現在の倍率より大きい、最小の段階
      const next = ZOOM_STEPS.find((step) => step > current + EPSILON);
      return next ?? current;
    }

    // 現在の倍率より小さい、最大の段階
    const next = [...ZOOM_STEPS].reverse().find((step) => step < current - EPSILON);
    return next ?? current;
  }

  /**
   * 倍率を検証する
   * @returns 数値でない、または範囲外の場合は初期値
   */
  public static normalizeZoomFactor(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return ZOOM_DEFAULT;
    }
    if (value < ZOOM_MIN - EPSILON || value > ZOOM_MAX + EPSILON) {
      return ZOOM_DEFAULT;
    }
    return value;
  }

  /**
   * キー入力をズーム操作に変換する
   * MEMO: キーボード配列（US／JIS）やテンキーの違いを吸収するため、メニューのアクセラレータではなくキー入力で判定する。
   *       Shiftの有無は問わない（JIS配列の「+」はShift+;、US配列の「+」はShift+=のため）
   * @param input キー入力
   * @param isMac Macの場合はtrue（修飾キーをCmdとする）
   * @returns ズーム操作（ズーム操作でない場合はnull）
   */
  public static getZoomAction(input: Input, isMac: boolean): ZoomAction | null {
    if (input.type !== "keyDown") {
      return null;
    }

    // 修飾キーの判定（MacはCmd、それ以外はCtrl。Altとの組み合わせは対象外）
    const isModifier = isMac ? input.meta : input.control;
    if (!isModifier || input.alt) {
      return null;
    }

    // 拡大（+、US配列の=、JIS配列の;、テンキーの+）
    if (["+", "=", ";"].includes(input.key) || input.code === "NumpadAdd") {
      return "in";
    }
    // 縮小（-、テンキーの-）
    if (input.key === "-" || input.code === "NumpadSubtract") {
      return "out";
    }
    // リセット（0、テンキーの0）
    if (input.key === "0" || input.code === "Numpad0") {
      return "reset";
    }

    return null;
  }

  /**
   * 拡大する
   */
  public static zoomIn(wc: WebContents) {
    this.changeZoomFactor(wc, this.getNextZoomFactor(wc.getZoomFactor(), "in"));
  }

  /**
   * 縮小する
   */
  public static zoomOut(wc: WebContents) {
    this.changeZoomFactor(wc, this.getNextZoomFactor(wc.getZoomFactor(), "out"));
  }

  /**
   * 倍率を初期値（100%）に戻す
   */
  public static resetZoom(wc: WebContents) {
    this.changeZoomFactor(wc, ZOOM_DEFAULT);
  }

  /**
   * キー入力を処理する（webContentsのbefore-input-eventから呼び出す）
   * MEMO: preventDefault()により、メニューのショートカットも抑止されるため、二重に実行されない
   */
  public static handleKeyInput(event: { preventDefault: () => void }, input: Input, wc: WebContents) {
    const action = this.getZoomAction(input, EnvUtil.isMac());
    if (!action) {
      return;
    }

    event.preventDefault();

    switch (action) {
      case "in":
        this.zoomIn(wc);
        break;
      case "out":
        this.zoomOut(wc);
        break;
      case "reset":
        this.resetZoom(wc);
        break;
    }
  }

  /**
   * 保存されている倍率を反映する
   */
  public static restoreZoom(wc: WebContents) {
    const factor = this.normalizeZoomFactor(AppWindowUtil.getZoomFactor());
    wc.setZoomFactor(factor);
  }

  /**
   * 倍率を変更し、保存する
   * 倍率が変わらない場合は何もしない
   */
  private static changeZoomFactor(wc: WebContents, factor: number) {
    if (Math.abs(wc.getZoomFactor() - factor) < EPSILON) {
      return;
    }

    wc.setZoomFactor(factor);
    AppWindowUtil.saveZoomFactor(factor);
  }
}
