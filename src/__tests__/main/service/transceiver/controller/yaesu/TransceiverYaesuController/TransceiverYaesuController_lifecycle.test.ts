import Constant from "@/common/Constant.js";
import { fireIpcEvent } from "@/main/main.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FakeSerialComm from "../../helpers/FakeSerialComm.js";
import type { Ft897Simulator, Ft991Simulator } from "../../helpers/YaesuRadioSimulators.js";
import {
  createFt897Context,
  createFt991Context,
  type YaesuTestContext,
} from "../../helpers/yaesuControllerTestUtil.js";

vi.mock("@/main/common/SerialComm.js", async () => ({
  default: (await import("../../helpers/FakeSerialComm.js")).default,
}));
vi.mock("@/main/main.js", () => ({ fireIpcEvent: vi.fn(), getMainWindow: vi.fn() }));
vi.mock("@/main/util/AppMainLogger.js", () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/main/util/I18nUtil4Main.js", () => ({ default: { getMsg: vi.fn(() => "msg") } }));

const { UNSET, SATELLITE, SPLIT } = Constant.Transceiver.SatelliteMode;

// 無線機の応答の遅延（ミリ秒）と、割り込むタイミング
const REPLY_DELAY_MS = 5;
const OFFSETS_MS = Array.from({ length: 30 }, (_, i) => i * 20 + 1);

type Ctx = YaesuTestContext<Ft897Simulator> | YaesuTestContext<Ft991Simulator>;
type Mode = typeof UNSET | typeof SATELLITE | typeof SPLIT;

const autoOn = (ctx: Ctx) => ctx.controller.initAutoOn(145990000, 145800000, "FM", "FM", 67);
const connected = async (ctx: Ctx, mode: Mode = UNSET, isAuto = false) => {
  await ctx.start();
  await ctx.run(ctx.controller.setSatelliteMode(mode));
  if (isAuto) {
    await ctx.run(autoOn(ctx));
  }
};

/** 実行中の処理：prepareの状態から、startを始める */
const RUNNINGS: {
  name: string;
  prepare: (ctx: Ctx) => Promise<unknown>;
  start: (ctx: Ctx) => Promise<unknown>;
}[] = [
  { name: "接続処理", prepare: () => Promise.resolve(), start: (ctx) => ctx.controller.start() },
  { name: "Autoの開始（SPLIT）", prepare: (ctx) => connected(ctx, SPLIT), start: autoOn },
  {
    name: "Autoの停止（SPLIT）",
    prepare: (ctx) => connected(ctx, SPLIT, true),
    start: (ctx) => ctx.controller.autoOff(),
  },
  {
    name: "モードの切り替え（Off→SPLIT）",
    prepare: (ctx) => connected(ctx),
    start: (ctx) => ctx.controller.setSatelliteMode(SPLIT),
  },
  {
    name: "定期処理（SPLIT、Auto On）",
    prepare: async (ctx) => {
      await connected(ctx, SPLIT, true);
      await ctx.controller.setFreq({ uplinkHz: 145992000, uplinkMode: "" });
    },
    start: (ctx) => ctx.controller["onTimer"](),
  },
];

describe.each([
  {
    model: "FT-897",
    create: createFt897Context as () => Ctx,
    // トーンの動作（8a：Off）、表示中のVFO
    isToneOff: (ctx: Ctx) => ["", "8a"].includes((ctx.sim as Ft897Simulator).toneMode),
    isRxVfo: (ctx: Ctx) => (ctx.sim as Ft897Simulator).displayed === 0,
  },
  {
    model: "FT-991",
    create: createFt991Context as () => Ctx,
    isToneOff: (ctx: Ctx) => ["", "0"].includes((ctx.sim as Ft991Simulator).ctcss),
    isRxVfo: (ctx: Ctx) => (ctx.sim as Ft991Simulator).a.freqHz === 145800000,
  },
])("TransceiverYaesuController 実行中の処理への割り込み：$model", ({ create, isToneOff, isRxVfo }) => {
  beforeEach(() => {
    vi.mocked(fireIpcEvent).mockClear();
  });

  function createDelayed() {
    const ctx = create();
    FakeSerialComm.replyDelayMs = REPLY_DELAY_MS;
    FakeSerialComm.closeDelayMs = 50;
    return ctx;
  }

  it.each(RUNNINGS)(
    "$nameの途中で切断すると、トーンとモードをOffにしてから切断すること",
    async ({ prepare, start }) => {
      for (const offset of OFFSETS_MS) {
        const ctx = createDelayed();
        await prepare(ctx);
        const running = start(ctx);
        await vi.advanceTimersByTimeAsync(offset);

        await ctx.run(ctx.controller.stop());
        await ctx.run(running);

        expect(ctx.sim.isSplit, `${offset}ms`).toBe(false);
        expect(isToneOff(ctx), `${offset}ms`).toBe(true);
        expect(isRxVfo(ctx), `${offset}ms`).toBe(true);
        expect(ctx.controller.isReady()).toBe(false);
        expect(fireIpcEvent).not.toHaveBeenCalled();
        vi.useRealTimers();
      }
    }
  );

  it.each(RUNNINGS.flatMap((running) => [UNSET, SPLIT].map((mode) => ({ ...running, mode }))))(
    "$nameの途中でモードを「$mode」にすると、無線機のモードが一致すること",
    async ({ name, prepare, start, mode }) => {
      for (const offset of OFFSETS_MS) {
        const ctx = createDelayed();
        await prepare(ctx);
        const running = start(ctx);
        await vi.advanceTimersByTimeAsync(offset);

        // 接続処理でシリアルを開く前は、未接続として失敗を返す
        const result = await ctx.run(ctx.controller.setSatelliteMode(mode));
        await ctx.run(running);

        expect(result, `${name} ${offset}ms`).toBe(true);
        expect(ctx.sim.isSplit, `${offset}ms`).toBe(mode === SPLIT);
        await ctx.run(ctx.controller.stop());
        vi.useRealTimers();
      }
    }
  );

  it.each(["トーンのOff", "SPLITのOff"])(
    "切断時に、%sでエラーが起きても、残りの後始末を行って切断すること",
    async (failedStep) => {
      const ctx = createDelayed();
      await connected(ctx, SPLIT, true);
      const isToneFailed = failedStep === "トーンのOff";
      const protocol = ctx.controller["protocol"];
      const termSpy = vi.spyOn(protocol, "term");
      if (isToneFailed) {
        vi.spyOn(protocol, "setTone").mockRejectedValue(new Error("失敗"));
      } else {
        vi.spyOn(protocol, "setSplit").mockRejectedValue(new Error("失敗"));
      }

      await ctx.run(ctx.controller.stop());

      expect(ctx.sim.isSplit).toBe(!isToneFailed);
      expect(isToneOff(ctx)).toBe(!isToneFailed);
      expect(termSpy).toHaveBeenCalledOnce();
      expect(ctx.controller.isReady()).toBe(false);
      vi.useRealTimers();
    }
  );

  it("定期処理中に、SATELLITE、SPLIT、Offの順に続けて切り替えた場合は、Offになること", async () => {
    const ctx = createDelayed();
    await connected(ctx);

    const running = ctx.controller["onTimer"]();
    await ctx.run(Promise.all([SATELLITE, SPLIT, UNSET].map((mode) => ctx.controller.setSatelliteMode(mode))));
    await ctx.run(running);

    expect(ctx.sim.isSplit).toBe(false);
    await ctx.run(ctx.controller.stop());
    vi.useRealTimers();
  });
});
