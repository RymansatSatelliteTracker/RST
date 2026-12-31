import CanvasUtil from "@/renderer/util/CanvasUtil.js";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("[正常系]人工衛星マーカーの色コードを取得を取得できる", () => {
  it("インデックスに対応する色コードを返す", () => {
    // given
    const index = 3;
    // when
    const colorCode = CanvasUtil.getSatelliteColorCode(index);
    // then
    expect(colorCode).toBe("#FF0000");
  });

  it("インデックスが10以上でも循環して色コードを返す", () => {
    // given
    const index = 12;
    // when
    const colorCode = CanvasUtil.getSatelliteColorCode(index);
    // then
    expect(colorCode).toBe("#FFA500");
  });
});

describe("[正常系]角度を単位付き文字列に変換できる", () => {
  beforeEach(() => {
    // Piniaのモックをセットアップ
    setActivePinia(createPinia());
  });

  afterEach(() => {
    // 必要に応じてクリーンアップ
    setActivePinia(undefined);
  });

  it("角度を文字列にフォーマットできる", () => {
    // given
    const angle = 45.678;
    // when
    const formatted = CanvasUtil.formatAngle(angle);
    // then
    expect(formatted).toBe("45.7°");
  });

  it("undefinedを渡すと'―'を返す", () => {
    // when
    const formatted = CanvasUtil.formatAngle(undefined);
    // then
    expect(formatted).toBe("―");
  });
});

describe("[正常系]文字列がブランクの場合に'―'に変換できる", () => {
  beforeEach(() => {
    // Piniaのモックをセットアップ
    setActivePinia(createPinia());
  });

  afterEach(() => {
    // 必要に応じてクリーンアップ
    setActivePinia(undefined);
  });

  it("値が空でない場合その値を返す", () => {
    // given
    const value = "test";
    // when
    const formatted = CanvasUtil.formatNullValue(value);
    // then
    expect(formatted).toBe("test");
  });

  it("値がnullの場合'―'を返す", () => {
    // when
    const formatted = CanvasUtil.formatNullValue(null);
    // then
    expect(formatted).toBe("―");
  });

  it("値がundefinedの場合'―'を返す", () => {
    // when
    const formatted = CanvasUtil.formatNullValue(undefined);
    // then
    expect(formatted).toBe("―");
  });
});

describe("CanvasUtil.setupHiDpiCanvas", () => {
  /**
   * canvasのモックを生成する
   * MEMO: jsdomはcanvasの描画機能を持たないため、getContextをモックする
   */
  function createCanvas(width = 300, height = 150, hasContext = true) {
    const context = { setTransform: vi.fn() };
    const canvas = {
      width,
      height,
      getContext: vi.fn(() => (hasContext ? context : null)),
    };
    return { canvas: canvas as unknown as HTMLCanvasElement, context };
  }

  it.each([
    [1, 200],
    [1.25, 250],
    [1.5, 300],
    [2, 400],
  ])("dpr=%s の場合、描画解像度を %s px にし、変換行列を設定する", (dpr, expectedSize) => {
    // given
    const { canvas, context } = createCanvas();
    // when
    const res = CanvasUtil.setupHiDpiCanvas(canvas, 200, 200, dpr);
    // then
    expect(res?.resized).toBe(true);
    expect(canvas.width).toBe(expectedSize);
    expect(canvas.height).toBe(expectedSize);
    expect(context.setTransform).toHaveBeenCalledWith(dpr, 0, 0, dpr, 0, 0);
  });

  it("解像度が同じ場合は、解像度を変更しない（内容をクリアしない）", () => {
    // given
    const { canvas, context } = createCanvas(300, 300);
    // when
    const res = CanvasUtil.setupHiDpiCanvas(canvas, 200, 200, 1.5);
    // then
    expect(res?.resized).toBe(false);
    expect(canvas.width).toBe(300);
    expect(context.setTransform).toHaveBeenCalledWith(1.5, 0, 0, 1.5, 0, 0);
  });

  it("小数の解像度は四捨五入する", () => {
    // given
    const { canvas } = createCanvas();
    // when
    CanvasUtil.setupHiDpiCanvas(canvas, 200, 200, 0.33);
    // then
    expect(canvas.width).toBe(66);
  });

  it("コンテキストが取得できない場合はnullを返す", () => {
    // given
    const { canvas } = createCanvas(300, 150, false);
    // when
    const res = CanvasUtil.setupHiDpiCanvas(canvas, 200, 200, 1);
    // then
    expect(res).toBeNull();
    expect(canvas.width).toBe(300);
  });
});

describe("CanvasUtil.getIlluminationState", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    setActivePinia(undefined);
  });

  it.each([
    { name: "AOSがnullなら欠損表示を返す", aos: null, los: 0, expected: "―" },
    { name: "LOSがundefinedなら欠損表示を返す", aos: 0, los: undefined, expected: "―" },
    { name: "AOSとLOSが日照なら日照のみを返す", aos: 0, los: 0, expected: "日照" },
    { name: "AOSとLOSが本影なら本影のみを返す", aos: 1, los: 1, expected: "本影" },
    { name: "日照から本影への遷移を表示する", aos: 0, los: 1, expected: "日照 -> 本影" },
    { name: "本影から日照への遷移を表示する", aos: 1, los: 0, expected: "本影 -> 日照" },
  ])("$name", ({ aos, los, expected }) => {
    expect(CanvasUtil.getIlluminationState(aos, los)).toBe(expected);
  });
});
