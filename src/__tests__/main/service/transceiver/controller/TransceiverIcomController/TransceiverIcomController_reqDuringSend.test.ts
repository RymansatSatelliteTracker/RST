import Constant from "@/common/Constant.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bcd,
  createIcomContext,
  disposeIcomContext,
  runOneCycle,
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

describe("TransceiverIcomController 送信中に届いた要求", () => {
  let ctx: IcomTestContext;

  beforeEach(async () => {
    ctx = createIcomContext();
    await startAndClear(ctx);
    await ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE);
    await runOneCycle(ctx);
    ctx.serial().clearSent();
  });

  afterEach(async () => {
    await disposeIcomContext(ctx);
  });

  /**
   * 指定のコマンドの送信中（送信の完了前）に、1回だけ処理を実行する
   */
  function onceDuringSend(targetBody: string, action: () => void) {
    let isDone = false;
    ctx.sim.override = (body) => {
      if (!isDone && Buffer.from(body).toString("hex") === targetBody) {
        isDone = true;
        action();
      }
      return undefined;
    };
  }

  /**
   * 送信したコマンドのうち、周波数・運用モード・データモードの設定のみを返す
   */
  function sentSetBodies(): string[] {
    return ctx.sentBodies().filter((body) => /^(00|06|1a06..)/.test(body));
  }

  it("Rx周波数：送信中に届いた別の値が、次の周期に送信されること", async () => {
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
    onceDuringSend(`00${bcd(435100000)}`, () => {
      void ctx.controller.setFreq({ downlinkHz: 435200000, downlinkMode: "" });
    });

    await runOneCycle(ctx);
    await runOneCycle(ctx);
    // 送信済みの要求は、再送しない
    await runOneCycle(ctx);

    expect(sentSetBodies()).toEqual([`00${bcd(435100000)}`, `00${bcd(435200000)}`]);
    expect(ctx.sim.main.freqHz).toBe(435200000);
  });

  it("Tx周波数：送信中に届いた別の値が、次の周期に送信されること", async () => {
    await ctx.controller.setFreq({ uplinkHz: 145910000, uplinkMode: "" });
    onceDuringSend(`00${bcd(145910000)}`, () => {
      void ctx.controller.setFreq({ uplinkHz: 145920000, uplinkMode: "" });
    });

    await runOneCycle(ctx);
    await runOneCycle(ctx);
    await runOneCycle(ctx);

    expect(sentSetBodies()).toEqual([`00${bcd(145910000)}`, `00${bcd(145920000)}`]);
    expect(ctx.sim.sub.freqHz).toBe(145920000);
  });

  it("周波数：送信中に届いた、同じ値の強制設定の要求が、次の周期に送信されること", async () => {
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
    onceDuringSend(`00${bcd(435100000)}`, () => {
      void ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" }, true);
    });

    await runOneCycle(ctx);
    await runOneCycle(ctx);
    await runOneCycle(ctx);

    expect(sentSetBodies()).toEqual([`00${bcd(435100000)}`, `00${bcd(435100000)}`]);
  });

  // 運用モード、データモードの、どちらの送信中に届いた場合も、要求ごとの組み合わせで送信すること
  it.each([
    ["運用モード", "0601"],
    ["データモード", "1a060000"],
  ])("Rx運用モード：%sの送信中に届いた別の値が、次の周期に送信されること", async (_name, targetBody) => {
    await ctx.controller.setMode({ downlinkHz: null, downlinkMode: "USB" });
    onceDuringSend(targetBody, () => {
      void ctx.controller.setMode({ downlinkHz: null, downlinkMode: "FM-D" });
    });

    await runOneCycle(ctx);
    await runOneCycle(ctx);
    await runOneCycle(ctx);

    expect(sentSetBodies()).toEqual(["0601", "1a060000", "0605", "1a060101"]);
    expect(ctx.sim.main).toMatchObject({ mode: "05", dataMode: "01" });
  });

  it.each([
    ["運用モード", "0601"],
    ["データモード", "1a060000"],
  ])("Tx運用モード：%sの送信中に届いた別の値が、次の周期に送信されること", async (_name, targetBody) => {
    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "USB" });
    onceDuringSend(targetBody, () => {
      void ctx.controller.setMode({ uplinkHz: null, uplinkMode: "FM-D" });
    });

    await runOneCycle(ctx);
    await runOneCycle(ctx);
    await runOneCycle(ctx);

    expect(sentSetBodies()).toEqual(["0601", "1a060000", "0605", "1a060101"]);
    expect(ctx.sim.sub).toMatchObject({ mode: "05", dataMode: "01" });
  });
});
