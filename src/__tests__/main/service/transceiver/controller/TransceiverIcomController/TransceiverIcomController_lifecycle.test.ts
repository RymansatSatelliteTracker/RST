import Constant from "@/common/Constant.js";
import { fireIpcEvent } from "@/main/main.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FakeSerialComm from "../helpers/FakeSerialComm.js";
import {
  CIV_IC9100,
  CIV_IC910,
  createIcomContext,
  disposeIcomContext,
  settle,
  startAndClear,
  type IcomTestContext,
} from "../helpers/icomControllerTestUtil.js";

vi.mock("@/main/common/SerialComm.js", async () => ({
  default: (await import("../helpers/FakeSerialComm.js")).default,
}));
vi.mock("@/main/main.js", () => ({ fireIpcEvent: vi.fn(), getMainWindow: vi.fn() }));
vi.mock("@/main/util/AppMainLogger.js", () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/main/util/I18nUtil4Main.js", () => ({ default: { getMsg: vi.fn(() => "msg") } }));

const { UNSET, SATELLITE, SPLIT } = Constant.Transceiver.SatelliteMode;
const { ICOM_IC9700, ICOM_IC9100, ICOM_IC910 } = Constant.Transceiver.TransceiverId;

// 無線機の応答の遅延（ミリ秒）と、割り込むタイミング（1コマンドずつずらす）
const REPLY_DELAY_MS = 5;
const OFFSETS_MS = Array.from({ length: 30 }, (_, i) => i * REPLY_DELAY_MS + 1);

type Ctx = IcomTestContext;
type Mode = typeof UNSET | typeof SATELLITE | typeof SPLIT;

/** タイマーを進めながら、処理の完了を待つ */
async function run<T>(promise: Promise<T>): Promise<T> {
  let isDone = false;
  const marked = promise.finally(() => (isDone = true));
  for (let i = 0; i < 1000 && !isDone; i++) {
    await vi.advanceTimersByTimeAsync(10);
  }
  return await marked;
}

const autoOn = (ctx: Ctx) => ctx.controller.initAutoOn(145990000, 145800000, "FM", "FM", 67);
const setMode = (ctx: Ctx, mode: Mode) => ctx.controller.setSatelliteMode(mode);

/** 実行中の処理：prepareの状態から、startを始める */
type Running = { name: string; prepare: (ctx: Ctx) => Promise<unknown>; start: (ctx: Ctx) => Promise<unknown> };
const connected = async (ctx: Ctx, mode: Mode = UNSET, isAuto = false) => {
  await run(ctx.controller.start());
  await run(setMode(ctx, mode));
  if (isAuto) {
    await run(autoOn(ctx));
  }
};
const RUNNINGS: Running[] = [
  { name: "接続処理", prepare: () => Promise.resolve(), start: (ctx) => ctx.controller.start() },
  { name: "Autoの開始（SPLIT）", prepare: (ctx) => connected(ctx, SPLIT), start: autoOn },
  { name: "Autoの開始（SATELLITE）", prepare: (ctx) => connected(ctx, SATELLITE), start: autoOn },
  {
    name: "Autoの停止（SPLIT）",
    prepare: (ctx) => connected(ctx, SPLIT, true),
    start: (ctx) => ctx.controller.autoOff(),
  },
  {
    name: "Autoの停止（SATELLITE）",
    prepare: (ctx) => connected(ctx, SATELLITE, true),
    start: (ctx) => ctx.controller.autoOff(),
  },
  { name: "モードの切り替え（Off→SPLIT）", prepare: (ctx) => connected(ctx), start: (ctx) => setMode(ctx, SPLIT) },
  {
    name: "モードの切り替え（SPLIT→SATELLITE）",
    prepare: (ctx) => connected(ctx, SPLIT, true),
    start: (ctx) => setMode(ctx, SATELLITE),
  },
  {
    name: "定期処理（SPLIT、Auto On）",
    prepare: async (ctx) => {
      await connected(ctx, SPLIT, true);
      await ctx.controller.setFreq({ uplinkHz: 145991000, uplinkMode: "" });
      await ctx.controller.setFreq({ downlinkHz: 145801000, downlinkMode: "" });
    },
    // 次の周期が始まるまで進める
    start: async (ctx) => {
      const count = ctx.sentBodies().length;
      while (ctx.sentBodies().length === count) {
        await vi.advanceTimersByTimeAsync(1);
      }
    },
  },
];

/** 無線機に残っている状態 */
const radioState = (ctx: Ctx) => ({
  isSplit: ctx.sim.isSplit,
  isSatelliteMode: ctx.sim.isSatelliteMode,
  isVfoA: ctx.sim.isVfoA,
  tones: [ctx.sim.toneA, ctx.sim.toneB, ctx.sim.toneSub],
});
const CLEAN = { isSplit: false, isSatelliteMode: false, isVfoA: true, tones: ["0", "0", "0"] };

/** 切断の後に、送信、定期処理、未接続の通知が残っていないことを確認する */
async function expectStopped(ctx: Ctx) {
  expect(ctx.controller.isReady()).toBe(false);
  const count = FakeSerialComm.instances.flatMap((serial) => serial.sent).length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(FakeSerialComm.instances.flatMap((serial) => serial.sent)).toHaveLength(count);
  expect(fireIpcEvent).not.toHaveBeenCalled();
}

describe.each([
  { model: "IC-9700", opts: { transceiverId: ICOM_IC9700 } },
  { model: "IC-9100", opts: { transceiverId: ICOM_IC9100, civAddress: CIV_IC9100 } },
])("TransceiverIcomController 実行中の処理への割り込み：$model", ({ opts }) => {
  beforeEach(() => {
    vi.mocked(fireIpcEvent).mockClear();
  });

  function create() {
    const ctx = createIcomContext(opts);
    FakeSerialComm.replyDelayMs = REPLY_DELAY_MS;
    FakeSerialComm.closeDelayMs = 50;
    return ctx;
  }

  it.each(RUNNINGS)(
    "$nameの途中で切断すると、トーンとモードをOffにしてから切断すること",
    async ({ prepare, start }) => {
      for (const offset of OFFSETS_MS) {
        const ctx = create();
        await prepare(ctx);
        const running = start(ctx);
        await vi.advanceTimersByTimeAsync(offset);

        await run(ctx.controller.stop());
        await run(running);

        expect(radioState(ctx), `${offset}ms`).toEqual(CLEAN);
        await expectStopped(ctx);
        vi.useRealTimers();
      }
    }
  );

  it.each(RUNNINGS.flatMap((running) => [UNSET, SATELLITE, SPLIT].map((mode) => ({ ...running, mode }))))(
    "$nameの途中でモードを「$mode」にすると、無線機のモードが一致すること",
    async ({ prepare, start, mode }) => {
      for (const offset of OFFSETS_MS) {
        const ctx = create();
        await prepare(ctx);
        const running = start(ctx);
        await vi.advanceTimersByTimeAsync(offset);

        expect(await run(setMode(ctx, mode)), `${offset}ms`).toBe(true);
        await run(running);
        await vi.advanceTimersByTimeAsync(2000);

        expect(ctx.sim.isSplit, `${offset}ms`).toBe(mode === SPLIT);
        expect(ctx.sim.isSatelliteMode, `${offset}ms`).toBe(mode === SATELLITE);

        await run(ctx.controller.stop());
        vi.useRealTimers();
      }
    }
  );

  it.each(
    [SATELLITE, UNSET].flatMap((from) =>
      ["NG", "無応答"].flatMap((failType) => [true, false].map((isSplitOffOk) => ({ from, failType, isSplitOffOk })))
    )
  )(
    "「$from」からSPLITにするときにSATELLITEの解除に失敗（$failType）しても、後から解除されること（SATELLITE中のSPLIT OffにOK=$isSplitOffOk）",
    async ({ from, failType, isSplitOffOk }) => {
      const ctx = create();
      await connected(ctx, from);
      // 無線機側の操作で、SATELLITEになっている場合を含む
      ctx.sim.isSatelliteMode = true;
      let isFail = true;
      ctx.sim.override = (body) => {
        const hex = Buffer.from(body).toString("hex");
        if (hex === "165a00" && isFail) {
          return failType === "NG" ? [ctx.sim.ng()] : [];
        }
        return hex === "0f00" && isSplitOffOk ? [ctx.sim.ok()] : undefined;
      };

      expect(await run(setMode(ctx, SPLIT))).toBe(false);
      isFail = false;
      await vi.advanceTimersByTimeAsync(3000);

      expect(ctx.sim.isSatelliteMode).toBe(false);
      await run(ctx.controller.stop());
      vi.useRealTimers();
    }
  );

  it.each([false, true].flatMap((isAuto) => [0, 100, 900, 5000].map((powerOnMs) => ({ isAuto, powerOnMs }))))(
    "電源Offで接続（Auto On=$isAuto）し、$powerOnMs ms後にSPLITで送信中の状態で応答を始めても、Txに書き込まないこと",
    async ({ isAuto, powerOnMs }) => {
      const ctx = create();
      ctx.sim.muted = true;
      ctx.sim.isSplit = true;
      ctx.sim.isTransmitting = true;
      const txFreqHz = ctx.sim.mainVfoB.freqHz;
      await run(ctx.controller.start());
      if (isAuto) {
        await run(ctx.controller.initAutoOn(435500000, 435100000, "FM", "FM", 67));
      }
      await vi.advanceTimersByTimeAsync(powerOnMs);
      ctx.sim.muted = false;
      await vi.advanceTimersByTimeAsync(3000);
      expect(ctx.sim.mainVfoB.freqHz).toBe(txFreqHz);

      if (!isAuto) {
        // 設定要求がない場合は、接続を維持し、受信に戻った後にSPLITを解除する
        expect(ctx.controller.isReady()).toBe(true);
        ctx.sim.isTransmitting = false;
        await run(ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435200000)));
        await vi.advanceTimersByTimeAsync(8000);
        expect(ctx.sim.isSplit).toBe(false);
      }
      await run(ctx.controller.stop());
      vi.useRealTimers();
    }
  );

  it.each([SPLIT, SATELLITE])(
    "「%s」の切断時に、トーンのOffでエラーが起きても、モードをOffにして切断すること",
    async (mode) => {
      const ctx = create();
      await connected(ctx, mode, true);
      vi.spyOn(ctx.controller as unknown as { autoOffExec: () => Promise<void> }, "autoOffExec").mockRejectedValue(
        new Error("失敗")
      );

      await run(ctx.controller.stop());

      expect(ctx.sim.isSplit).toBe(false);
      expect(ctx.sim.isSatelliteMode).toBe(false);
      await expectStopped(ctx);
      vi.useRealTimers();
    }
  );

  it.each([
    { name: "SPLIT", op: (ctx: Ctx) => setMode(ctx, SPLIT) },
    { name: "SATELLITE", op: (ctx: Ctx) => setMode(ctx, SATELLITE) },
    { name: "Auto On", op: autoOn },
    { name: "Auto Off", op: (ctx: Ctx) => ctx.controller.autoOff() },
  ])("停止中に要求された$nameは、無線機に何も書き込まないこと", async ({ op }) => {
    const ctx = create();
    await connected(ctx, SPLIT, true);
    ctx.serial().clearSent();

    const stopping = ctx.controller.stop();
    const requested = op(ctx);
    await run(stopping);
    await run(requested);

    // VFO BのトーンOff→VFO A→SPLIT Offで終わること
    expect(ctx.sentBodies().slice(-2)).toEqual(["0700", "0f00"]);
    expect(radioState(ctx)).toEqual(CLEAN);
    await expectStopped(ctx);
    vi.useRealTimers();
  });

  it("停止が重ねて要求された場合は、後始末を1回だけ行い、どちらも切断の完了を待つこと", async () => {
    const ctx = create();
    await connected(ctx, SPLIT, true);
    ctx.serial().clearSent();

    const first = ctx.controller.stop();
    await run(ctx.controller.stop());
    expect(ctx.controller.isReady()).toBe(false);
    await first;

    expect(ctx.sentBodies().filter((body) => body === "0f00")).toHaveLength(1);
    vi.useRealTimers();
  });

  it("停止の後に、接続し直せること", async () => {
    const ctx = create();
    await connected(ctx, SPLIT, true);
    void ctx.controller.stop();
    // memo: コールバックは停止時に解除されるため、サービスと同様に設定し直す
    const restarted = (async () => {
      await ctx.controller.stop();
      ctx.controller.setFrequencyCallback(ctx.freqCb);
      ctx.controller.setModeCallback(ctx.modeCb);
      await ctx.controller.start();
    })();
    await run(restarted);

    expect(await run(setMode(ctx, SPLIT))).toBe(true);
    expect(ctx.sim.isSplit).toBe(true);
    await run(ctx.controller.stop());
    vi.useRealTimers();
  });

  it("Auto OnのままSPLITで送信中に切断した場合は、書き込まずに切断すること", async () => {
    const ctx = create();
    await connected(ctx, SPLIT, true);
    ctx.sim.isTransmitting = true;
    ctx.serial().clearSent();

    await run(ctx.controller.stop());

    expect(ctx.sentBodies().length).toBeGreaterThan(0);
    expect(ctx.sentBodies().every((body) => body === "1c00")).toBe(true);
    await expectStopped(ctx);
    vi.useRealTimers();
  });
});

describe("TransceiverIcomController SATELLITEの設定の結果", () => {
  const models = [
    { model: "IC-9700", opts: { transceiverId: ICOM_IC9700 }, on: "165a01", off: "165a00" },
    { model: "IC-910", opts: { transceiverId: ICOM_IC910, civAddress: CIV_IC910 }, on: "1a0701", off: "1a0700" },
  ];
  const hex = (body: number[]) => Buffer.from(body).toString("hex");

  it.each(models)("$model：SATELLITE OnにNGの場合は、falseを返してOffの状態にすること", async ({ opts, on }) => {
    const ctx = createIcomContext(opts);
    await startAndClear(ctx);
    ctx.sim.override = (body) => (hex(body) === on ? [ctx.sim.ng()] : undefined);

    expect(await run(setMode(ctx, SATELLITE))).toBe(false);

    // Offの状態のため、次はSATELLITEにできる
    ctx.sim.override = null;
    await vi.advanceTimersByTimeAsync(ctx.intervalMs);
    await settle();
    expect(await run(setMode(ctx, SATELLITE))).toBe(true);
    expect(ctx.sim.isSatelliteMode).toBe(true);
    await disposeIcomContext(ctx);
  });

  it("IC-9700：SATELLITE OffにNGの場合は保留し、定期処理でOffにすること", async () => {
    const ctx = createIcomContext(models[0].opts);
    await startAndClear(ctx);
    await run(setMode(ctx, SATELLITE));
    ctx.sim.override = (body) => (hex(body) === models[0].off ? [ctx.sim.ng()] : undefined);

    expect(await run(setMode(ctx, UNSET))).toBe(true);
    expect(ctx.sim.isSatelliteMode).toBe(true);

    ctx.sim.override = null;
    await vi.advanceTimersByTimeAsync(ctx.intervalMs);
    await settle();
    expect(ctx.sim.isSatelliteMode).toBe(false);
    await disposeIcomContext(ctx);
  });
});
