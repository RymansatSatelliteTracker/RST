import useDevicePixelRatio from "@/renderer/components/organisms/Radar/useDevicePixelRatio.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App, type Ref } from "vue";

/**
 * matchMediaのモック
 * MEMO: jsdomはmatchMediaを持たないため、登録されたクエリとリスナを記録するモックを用意する
 */
type MockMediaQuery = {
  media: string;
  listeners: Array<() => void>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
};
let mediaQueries: MockMediaQuery[] = [];

function mockMatchMedia() {
  mediaQueries = [];
  window.matchMedia = vi.fn((media: string) => {
    const mq: MockMediaQuery = {
      media,
      listeners: [],
      addEventListener: vi.fn((_type: string, listener: () => void) => mq.listeners.push(listener)),
      removeEventListener: vi.fn((_type: string, listener: () => void) => {
        mq.listeners = mq.listeners.filter((l) => l !== listener);
      }),
    };
    mediaQueries.push(mq);
    return mq as unknown as MediaQueryList;
  }) as unknown as typeof window.matchMedia;
}

function setDevicePixelRatio(value: number) {
  Object.defineProperty(window, "devicePixelRatio", { value, configurable: true });
}

let app: App | null = null;

/**
 * フックをマウントする
 */
function mountHook(): Ref<number> {
  const holder: { dpr?: Ref<number> } = {};
  app = createApp({
    setup() {
      holder.dpr = useDevicePixelRatio().dpr;
      return () => null;
    },
  });
  app.mount(document.createElement("div"));
  return holder.dpr!;
}

describe("useDevicePixelRatio", () => {
  beforeEach(() => {
    mockMatchMedia();
    setDevicePixelRatio(1);
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    vi.restoreAllMocks();
  });

  it("マウント時に現在のdevicePixelRatioを返し、その値でメディアクエリを登録する", () => {
    setDevicePixelRatio(1.25);
    const dpr = mountHook();

    expect(dpr.value).toBe(1.25);
    expect(mediaQueries).toHaveLength(1);
    expect(mediaQueries[0].media).toBe("(resolution: 1.25dppx)");
    expect(mediaQueries[0].listeners).toHaveLength(1);
  });

  it("devicePixelRatioが変化した場合、値を更新し、新しい値でメディアクエリを登録し直す", () => {
    const dpr = mountHook();

    // 変化を通知
    setDevicePixelRatio(1.5);
    mediaQueries[0].listeners[0]();

    expect(dpr.value).toBe(1.5);
    // 古いクエリのリスナは解除される
    expect(mediaQueries[0].listeners).toHaveLength(0);
    // 新しい値で登録される
    expect(mediaQueries[1].media).toBe("(resolution: 1.5dppx)");
    expect(mediaQueries[1].listeners).toHaveLength(1);
  });

  it("アンマウント時にリスナを解除する", () => {
    mountHook();
    app?.unmount();
    app = null;

    expect(mediaQueries[0].listeners).toHaveLength(0);
  });
});
