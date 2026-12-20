import AppZoomUtil, { ZOOM_DEFAULT, ZOOM_MAX, ZOOM_MIN } from "@/main/util/AppZoomUtil.js";
import type { Input, WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

// electron-storeを使用するため、AppWindowUtilはモックする
const { saveZoomFactor, getZoomFactor } = vi.hoisted(() => ({
  saveZoomFactor: vi.fn(),
  getZoomFactor: vi.fn(),
}));
vi.mock("@/main/util/AppWindowUtil.js", () => ({
  default: { saveZoomFactor, getZoomFactor },
}));

// Mac以外の環境として扱う
vi.mock("@/common/util/EnvUtil.js", () => ({
  default: {
    isMac: vi.fn(() => false),
  },
}));

/**
 * キー入力を生成する
 */
function createInput(params: Partial<Input>): Input {
  return {
    type: "keyDown",
    key: "",
    code: "",
    control: false,
    meta: false,
    alt: false,
    shift: false,
    ...params,
  } as Input;
}

/**
 * webContentsのモックを生成する
 * @returns wc: webContents、setZoomFactor: 倍率設定のモック関数
 */
function createWebContents(initialFactor: number) {
  let factor = initialFactor;
  const setZoomFactor = vi.fn((value: number) => {
    factor = value;
  });
  const wc = {
    getZoomFactor: vi.fn(() => factor),
    setZoomFactor,
  } as unknown as WebContents;
  return { wc, setZoomFactor };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("AppZoomUtil.getNextZoomFactor", () => {
  it("拡大：次の段階の倍率を返す", () => {
    expect(AppZoomUtil.getNextZoomFactor(1.0, "in")).toBe(1.1);
    expect(AppZoomUtil.getNextZoomFactor(1.1, "in")).toBe(1.25);
    expect(AppZoomUtil.getNextZoomFactor(0.25, "in")).toBe(0.33);
  });

  it("縮小：前の段階の倍率を返す", () => {
    expect(AppZoomUtil.getNextZoomFactor(1.0, "out")).toBe(0.9);
    expect(AppZoomUtil.getNextZoomFactor(0.5, "out")).toBe(0.33);
    expect(AppZoomUtil.getNextZoomFactor(1.5, "out")).toBe(1.25);
  });

  it("上限・下限では現在の倍率を返す", () => {
    expect(AppZoomUtil.getNextZoomFactor(ZOOM_MAX, "in")).toBe(ZOOM_MAX);
    expect(AppZoomUtil.getNextZoomFactor(ZOOM_MIN, "out")).toBe(ZOOM_MIN);
  });

  it("段階表にない倍率からは、最も近い大きい／小さい段階に進む", () => {
    expect(AppZoomUtil.getNextZoomFactor(1.05, "in")).toBe(1.1);
    expect(AppZoomUtil.getNextZoomFactor(1.05, "out")).toBe(1.0);
  });

  it("浮動小数の誤差がある倍率でも、同じ段階に留まらない", () => {
    expect(AppZoomUtil.getNextZoomFactor(1.0000000001, "in")).toBe(1.1);
    expect(AppZoomUtil.getNextZoomFactor(1.0999999999, "out")).toBe(1.0);
  });
});

describe("AppZoomUtil.normalizeZoomFactor", () => {
  it("範囲内の値はそのまま返す", () => {
    expect(AppZoomUtil.normalizeZoomFactor(0.25)).toBe(0.25);
    expect(AppZoomUtil.normalizeZoomFactor(1.25)).toBe(1.25);
    expect(AppZoomUtil.normalizeZoomFactor(1.5)).toBe(1.5);
  });

  it("範囲外の値は初期値を返す", () => {
    expect(AppZoomUtil.normalizeZoomFactor(0.1)).toBe(ZOOM_DEFAULT);
    expect(AppZoomUtil.normalizeZoomFactor(2.0)).toBe(ZOOM_DEFAULT);
  });

  it("数値でない値は初期値を返す", () => {
    expect(AppZoomUtil.normalizeZoomFactor(undefined)).toBe(ZOOM_DEFAULT);
    expect(AppZoomUtil.normalizeZoomFactor(null)).toBe(ZOOM_DEFAULT);
    expect(AppZoomUtil.normalizeZoomFactor("1.25")).toBe(ZOOM_DEFAULT);
    expect(AppZoomUtil.normalizeZoomFactor(NaN)).toBe(ZOOM_DEFAULT);
    expect(AppZoomUtil.normalizeZoomFactor(Infinity)).toBe(ZOOM_DEFAULT);
  });
});

describe("AppZoomUtil.getZoomAction", () => {
  it.each([
    ["+", "Semicolon", "in"],
    ["=", "Equal", "in"],
    [";", "Semicolon", "in"],
    ["+", "NumpadAdd", "in"],
    ["-", "Minus", "out"],
    ["-", "NumpadSubtract", "out"],
    ["0", "Digit0", "reset"],
    ["0", "Numpad0", "reset"],
  ])("Ctrl + key=%s code=%s は %s", (key, code, expected) => {
    expect(AppZoomUtil.getZoomAction(createInput({ key, code, control: true }), false)).toBe(expected);
  });

  it("Shift付きでも判定する（JIS配列の Ctrl + Shift + ; ＝ Ctrl + +）", () => {
    const input = createInput({ key: "+", code: "Semicolon", control: true, shift: true });
    expect(AppZoomUtil.getZoomAction(input, false)).toBe("in");
  });

  it("修飾キーなしの場合はnull", () => {
    expect(AppZoomUtil.getZoomAction(createInput({ key: "+" }), false)).toBeNull();
  });

  it("Alt付きの場合はnull", () => {
    expect(AppZoomUtil.getZoomAction(createInput({ key: "+", control: true, alt: true }), false)).toBeNull();
  });

  it("keyUpの場合はnull", () => {
    expect(AppZoomUtil.getZoomAction(createInput({ type: "keyUp", key: "+", control: true }), false)).toBeNull();
  });

  it("ズーム以外のキーの場合はnull", () => {
    expect(AppZoomUtil.getZoomAction(createInput({ key: "a", code: "KeyA", control: true }), false)).toBeNull();
  });

  it("MacではCmdを修飾キーとし、Ctrlは対象外とする", () => {
    expect(AppZoomUtil.getZoomAction(createInput({ key: "+", meta: true }), true)).toBe("in");
    expect(AppZoomUtil.getZoomAction(createInput({ key: "+", control: true }), true)).toBeNull();
  });

  it("Mac以外ではCmd（meta）は対象外とする", () => {
    expect(AppZoomUtil.getZoomAction(createInput({ key: "+", meta: true }), false)).toBeNull();
  });
});

describe("AppZoomUtil.zoomIn / zoomOut / resetZoom", () => {
  it("拡大すると倍率を反映し、保存する", () => {
    const { wc, setZoomFactor } = createWebContents(1.0);
    AppZoomUtil.zoomIn(wc);
    expect(setZoomFactor).toHaveBeenCalledWith(1.1);
    expect(saveZoomFactor).toHaveBeenCalledWith(1.1);
  });

  it("縮小すると倍率を反映し、保存する", () => {
    const { wc, setZoomFactor } = createWebContents(1.0);
    AppZoomUtil.zoomOut(wc);
    expect(setZoomFactor).toHaveBeenCalledWith(0.9);
    expect(saveZoomFactor).toHaveBeenCalledWith(0.9);
  });

  it("リセットすると100%に戻し、保存する", () => {
    const { wc, setZoomFactor } = createWebContents(1.5);
    AppZoomUtil.resetZoom(wc);
    expect(setZoomFactor).toHaveBeenCalledWith(1.0);
    expect(saveZoomFactor).toHaveBeenCalledWith(1.0);
  });

  it("上限で拡大しても、倍率の反映・保存を行わない", () => {
    const { wc, setZoomFactor } = createWebContents(ZOOM_MAX);
    AppZoomUtil.zoomIn(wc);
    expect(setZoomFactor).not.toHaveBeenCalled();
    expect(saveZoomFactor).not.toHaveBeenCalled();
  });

  it("下限で縮小しても、倍率の反映・保存を行わない", () => {
    const { wc, setZoomFactor } = createWebContents(ZOOM_MIN);
    AppZoomUtil.zoomOut(wc);
    expect(setZoomFactor).not.toHaveBeenCalled();
    expect(saveZoomFactor).not.toHaveBeenCalled();
  });

  it("100%でリセットしても、倍率の反映・保存を行わない", () => {
    const { wc, setZoomFactor } = createWebContents(1.0);
    AppZoomUtil.resetZoom(wc);
    expect(setZoomFactor).not.toHaveBeenCalled();
    expect(saveZoomFactor).not.toHaveBeenCalled();
  });
});

describe("AppZoomUtil.handleKeyInput", () => {
  it("ズーム操作のキーの場合は、preventDefaultを呼び、倍率を変更する", () => {
    const { wc, setZoomFactor } = createWebContents(1.0);
    const event = { preventDefault: vi.fn() };
    AppZoomUtil.handleKeyInput(event, createInput({ key: "+", control: true }), wc);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(setZoomFactor).toHaveBeenCalledWith(1.1);
  });

  it("上限でもpreventDefaultを呼ぶ（デフォルトメニューのズームを動作させない）", () => {
    const { wc, setZoomFactor } = createWebContents(ZOOM_MAX);
    const event = { preventDefault: vi.fn() };
    AppZoomUtil.handleKeyInput(event, createInput({ key: "+", control: true }), wc);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(setZoomFactor).not.toHaveBeenCalled();
  });

  it("ズーム操作以外のキーの場合は、何もしない", () => {
    const { wc, setZoomFactor } = createWebContents(1.0);
    const event = { preventDefault: vi.fn() };
    AppZoomUtil.handleKeyInput(event, createInput({ key: "c", control: true }), wc);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(setZoomFactor).not.toHaveBeenCalled();
  });
});

describe("AppZoomUtil.restoreZoom", () => {
  it("保存されている倍率を反映する", () => {
    getZoomFactor.mockReturnValue(1.25);
    const { wc, setZoomFactor } = createWebContents(1.0);
    AppZoomUtil.restoreZoom(wc);
    expect(setZoomFactor).toHaveBeenCalledWith(1.25);
  });

  it("未保存の場合は100%を反映する", () => {
    getZoomFactor.mockReturnValue(undefined);
    const { wc, setZoomFactor } = createWebContents(1.0);
    AppZoomUtil.restoreZoom(wc);
    expect(setZoomFactor).toHaveBeenCalledWith(1.0);
  });

  it("保存値が範囲外の場合は100%を反映する", () => {
    getZoomFactor.mockReturnValue(3.0);
    const { wc, setZoomFactor } = createWebContents(1.0);
    AppZoomUtil.restoreZoom(wc);
    expect(setZoomFactor).toHaveBeenCalledWith(1.0);
  });
});
