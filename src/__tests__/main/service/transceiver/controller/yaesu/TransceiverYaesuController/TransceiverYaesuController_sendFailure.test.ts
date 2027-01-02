import Constant from "@/common/Constant.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import FakeSerialComm from "../../helpers/FakeSerialComm.js";
import {
  createFt897Context,
  createFt991Context,
  disposeYaesuContext,
  type YaesuTestContext,
} from "../../helpers/yaesuControllerTestUtil.js";
import type { Ft897Simulator, Ft991Simulator } from "../../helpers/YaesuRadioSimulators.js";

/**
 * 送信中の要求、停止、送信の失敗に関するテスト（PR #282 のレビュー指摘）
 * コマンド列ではなく、無線機（シミュレータ）の最終的な状態で検証する。
 */

vi.mock("@/main/common/SerialComm.js", async () => ({
  default: (await import("../../helpers/FakeSerialComm.js")).default,
}));
vi.mock("@/main/main.js", () => ({ fireIpcEvent: vi.fn(), getMainWindow: vi.fn() }));
vi.mock("@/main/util/AppMainLogger.js", () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/main/util/I18nUtil4Main.js", () => ({ default: { getMsg: vi.fn(() => "msg") } }));

const OpeMode = Constant.Transceiver.OpeMode;
// Rx、Txの周波数（シミュレータの初期値は、表示中のVFOが145MHz帯、もう一方が435MHz帯）
const RX = 145810000;
const TX = 435010000;

const down = (downlinkHz: number | null, downlinkMode = "") => ({ downlinkHz, downlinkMode }) as never;
const up = (uplinkHz: number | null, uplinkMode = "") => ({ uplinkHz, uplinkMode }) as never;
const downMode = (downlinkMode: string) => ({ downlinkMode }) as never;
const upMode = (uplinkMode: string) => ({ uplinkMode }) as never;
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const ascii = (b: Uint8Array) => Buffer.from(b).toString("ascii");

/**
 * n回目に該当した送信のみを失敗させる
 */
function failNth(isTarget: (b: Uint8Array) => boolean, n: number) {
  let count = 0;
  FakeSerialComm.failSend = (b) => isTarget(b) && ++count === n;
}

/**
 * 最初に該当したコマンドの送信時に、処理を1回だけ実行する（送信の完了待ちの間に届いた要求の再現）
 */
function onceOnSend(isTarget: (b: Uint8Array) => boolean, action: () => void) {
  let isDone = false;
  const responder = FakeSerialComm.responder;
  FakeSerialComm.responder = (b) => {
    if (!isDone && isTarget(b)) {
      isDone = true;
      action();
    }
    return responder?.(b) ?? [];
  };
}

describe("TransceiverYaesuController（FT-897）：送信中の要求、停止、送信の失敗", () => {
  let ctx: YaesuTestContext<Ft897Simulator>;

  const isToggle = (b: Uint8Array) => b[4] === 0x81;
  const isSetFreq = (b: Uint8Array) => b[4] === 0x01;
  const isSetMode = (b: Uint8Array) => b[4] === 0x07;
  const rxVfo = () => ctx.sim.vfos[0];
  const txVfo = () => ctx.sim.vfos[1];

  async function startSatelliteMode() {
    ctx = createFt897Context();
    await ctx.start();
    await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE));
    ctx.clear();
  }

  afterEach(async () => {
    FakeSerialComm.failSend = null;
    await disposeYaesuContext(ctx);
  });

  describe("送信の完了待ちの間に届いた要求", () => {
    it("Rx周波数：別の値の要求が、次の周期に送信されること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(down(RX));
      onceOnSend(isSetFreq, () => void ctx.controller.setFreq(down(RX + 5000)));

      await ctx.cycle();
      expect(rxVfo().freqHz).toBe(RX);
      await ctx.cycle();

      expect(rxVfo().freqHz).toBe(RX + 5000);
    });

    it("Rx周波数：送信前の値へ戻す要求が、次の周期に送信されること", async () => {
      await startSatelliteMode();
      const before = rxVfo().freqHz;
      await ctx.controller.setFreq(down(RX));
      onceOnSend(isSetFreq, () => void ctx.controller.setFreq(down(before)));

      await ctx.cycle();
      await ctx.cycle();

      expect(rxVfo().freqHz).toBe(before);
    });

    it("Rx周波数：同じ値の強制設定の要求が、次の周期にもう一度送信されること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(down(RX));
      onceOnSend(isSetFreq, () => void ctx.controller.setFreq(down(RX), true));

      await ctx.cycle();
      ctx.clear();
      await ctx.cycle();

      expect(ctx.sentHex()).toContain("1458100001");
    });

    it("Rx周波数：新しい要求がない場合は、再送しないこと", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(down(RX));

      await ctx.cycle();
      ctx.clear();
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual(["0000000003"]);
    });

    it("Rxの運用モード：別の値の要求が、次の周期に送信されること", async () => {
      await startSatelliteMode();
      await ctx.controller.setMode(downMode(OpeMode.USB));
      onceOnSend(isSetMode, () => void ctx.controller.setMode(downMode(OpeMode.CW)));

      await ctx.cycle();
      await ctx.cycle();

      expect(rxVfo().mode).toBe(0x02);
    });

    it("Txの周波数、運用モード：別の値の要求が、次の周期に送信されること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(up(TX));
      onceOnSend(isSetFreq, () => void ctx.controller.setFreq(up(TX + 5000)));
      await ctx.cycle();
      await ctx.cycle();
      expect(txVfo().freqHz).toBe(TX + 5000);

      await ctx.controller.setMode(upMode(OpeMode.USB));
      onceOnSend(isSetMode, () => void ctx.controller.setMode(upMode(OpeMode.CW)));
      await ctx.cycle();
      await ctx.cycle();
      expect(txVfo()).toEqual({ freqHz: TX + 5000, mode: 0x02 });
    });
  });

  describe("停止", () => {
    it("Tx VFOの設定中に停止しても、Rx VFOへ戻してから切断すること", async () => {
      await startSatelliteMode();
      FakeSerialComm.replyDelayMs = 30;
      await ctx.controller.setFreq(up(TX));
      const cycle = ctx.controller["onTimer"]();
      // Tx VFOへ切り替わるまで進める
      while (ctx.sim.displayed === 0) {
        await vi.advanceTimersByTimeAsync(5);
      }

      await ctx.run(Promise.all([cycle, ctx.controller.stop()]));

      expect(ctx.sim.displayed).toBe(0);
      expect(rxVfo().freqHz).toBe(145800000);
      expect(ctx.controller.isReady()).toBe(false);
    });

    it("AutoOffの直後に停止しても、トーンをOffにし、Rx VFOへ戻してから切断すること", async () => {
      await startSatelliteMode();
      FakeSerialComm.replyDelayMs = 30;

      await ctx.run(Promise.all([ctx.controller.autoOff(), ctx.controller.stop()]));

      expect(ctx.sim.toneMode).toBe("8a");
      expect(ctx.sim.displayed).toBe(0);
    });

    it("停止を待っているAutoOnは、何も設定しないこと", async () => {
      await startSatelliteMode();
      FakeSerialComm.replyDelayMs = 30;
      await ctx.controller.setFreq(down(RX));
      const cycle = ctx.controller["onTimer"]();
      await vi.advanceTimersByTimeAsync(10);
      const autoOn = ctx.controller.initAutoOn(TX, RX + 5000, OpeMode.USB, OpeMode.USB, null);

      await ctx.run(Promise.all([cycle, autoOn, ctx.controller.stop()]));

      expect(rxVfo()).toEqual({ freqHz: RX, mode: 0x08 });
      expect(txVfo()).toEqual({ freqHz: 435000000, mode: 0x08 });
    });

    it("停止が重ねて呼ばれた場合は、どちらも、切断の完了を待つこと", async () => {
      await startSatelliteMode();
      FakeSerialComm.replyDelayMs = 30;
      await ctx.controller.setFreq(up(TX));
      const cycle = ctx.controller["onTimer"]();
      await vi.advanceTimersByTimeAsync(10);
      const close = vi.spyOn(ctx.serial(), "close");

      void ctx.controller.stop();
      await ctx.run(ctx.controller.stop());

      expect(ctx.controller.isReady()).toBe(false);
      expect(close).toHaveBeenCalledTimes(1);
      await ctx.run(cycle);
    });

    it("開始処理の途中で停止した場合は、切断し、定期処理を開始しないこと", async () => {
      ctx = createFt897Context();
      FakeSerialComm.replyDelayMs = 30;
      const start = ctx.controller.start();
      await vi.advanceTimersByTimeAsync(10);

      await ctx.run(Promise.all([start, ctx.controller.stop()]));

      expect(ctx.controller.isReady()).toBe(false);
      expect(ctx.controller["sendAndRecvTimer"]).toBeNull();
    });

    it("停止の後に、再度開始できること", async () => {
      await startSatelliteMode();
      await ctx.run(ctx.controller.stop());

      await ctx.start();
      await ctx.controller.setFreq(down(RX));
      await ctx.cycle();

      expect(rxVfo().freqHz).toBe(RX);
    });
  });

  describe("送信の失敗", () => {
    it("Tx VFOへの切り替えに失敗した場合は、Rx VFOを書き換えず、次の周期にTxを設定すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(up(TX));
      await ctx.controller.setMode(upMode(OpeMode.USB));
      failNth(isToggle, 1);

      await ctx.cycle();
      expect(rxVfo()).toEqual({ freqHz: 145800000, mode: 0x08 });
      expect(ctx.sim.displayed).toBe(0);
      await ctx.cycle();

      expect(rxVfo()).toEqual({ freqHz: 145800000, mode: 0x08 });
      expect(txVfo()).toEqual({ freqHz: TX, mode: 0x01 });
    });

    it("Rx、Txの設定に失敗した場合は、次の周期に再送すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(down(RX));
      failNth(isSetFreq, 1);
      await ctx.cycle();
      expect(rxVfo().freqHz).toBe(145800000);
      await ctx.cycle();
      expect(rxVfo().freqHz).toBe(RX);

      await ctx.controller.setFreq(up(TX));
      failNth(isSetFreq, 1);
      await ctx.cycle();
      expect(txVfo().freqHz).toBe(435000000);
      await ctx.cycle();
      expect(txVfo().freqHz).toBe(TX);
      expect(ctx.sim.displayed).toBe(0);
    });

    it("Rx VFOへ戻せなかった場合は、次の周期に戻し、Txの値をRxとして通知しないこと", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(up(TX));
      failNth(isToggle, 2);
      await ctx.cycle();
      expect(ctx.sim.displayed).toBe(1);

      await ctx.cycle();

      expect(ctx.sim.displayed).toBe(0);
      expect(txVfo().freqHz).toBe(TX);
      expect(rxVfo().freqHz).toBe(145800000);
      expect(ctx.freqData()).toEqual([]);
    });

    it("Rx VFOへ戻せなかった状態で停止した場合は、戻してから切断すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq(up(TX));
      failNth(isToggle, 2);
      await ctx.cycle();

      await ctx.run(ctx.controller.stop());

      expect(ctx.sim.displayed).toBe(0);
    });

    it("トーンの設定に失敗した場合は、次の周期に再試行すること", async () => {
      await startSatelliteMode();
      failNth((b) => b[4] === 0x0b, 1);

      await ctx.run(ctx.controller.initAutoOn(TX, RX, OpeMode.FM, OpeMode.FM, 88.5));
      expect(ctx.sim.toneFreq).toBe("");
      await ctx.cycle();

      expect(ctx.sim.toneFreq).not.toBe("");
      expect(ctx.sim.displayed).toBe(0);
    });

    it("SPLITの設定に失敗した場合は、falseを返し、サテライトモードを変更しないこと。再度設定できること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      failNth((b) => hex(b) === "0000000002", 1);

      expect(await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE))).toBe(false);
      expect(ctx.sim.isSplit).toBe(false);
      expect(await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE))).toBe(true);
      expect(ctx.sim.isSplit).toBe(true);
    });
  });
});

describe("TransceiverYaesuController（FT-991）：送信中の要求、停止、送信の失敗", () => {
  let ctx: YaesuTestContext<Ft991Simulator>;

  const isSwap = (b: Uint8Array) => ascii(b) === "SV;";
  const isSetMode = (b: Uint8Array) => ascii(b).startsWith("MD0");

  async function startSatelliteMode() {
    ctx = createFt991Context();
    await ctx.start();
    await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE));
    ctx.clear();
  }

  afterEach(async () => {
    FakeSerialComm.failSend = null;
    await disposeYaesuContext(ctx);
  });

  it("Txの運用モード：送信の完了待ちの間に届いた要求が、次の周期に送信されること", async () => {
    await startSatelliteMode();
    await ctx.controller.setMode(upMode(OpeMode.USB));
    onceOnSend(isSwap, () => void ctx.controller.setMode(upMode(OpeMode.CW)));

    await ctx.cycle();
    await ctx.cycle();

    expect(ctx.sim.b.mode).toBe("3");
    expect(ctx.sim.a.mode).toBe("4");
  });

  it("VFOの入れ替え中に停止しても、元に戻してから切断すること", async () => {
    await startSatelliteMode();
    await ctx.controller.setMode(upMode(OpeMode.USB));
    const cycle = ctx.controller["onTimer"]();
    while (ctx.sim.a.freqHz === 145800000) {
      await vi.advanceTimersByTimeAsync(5);
    }

    await ctx.run(Promise.all([cycle, ctx.controller.stop()]));

    expect(ctx.sim.a).toEqual({ freqHz: 145800000, mode: "4" });
    expect(ctx.sim.b).toEqual({ freqHz: 435000000, mode: "2" });
    expect(ctx.controller.isReady()).toBe(false);
  });

  it("最初の入れ替えに失敗した場合は、VFO-Aを書き換えず、次の周期に設定すること", async () => {
    await startSatelliteMode();
    await ctx.controller.setMode(upMode(OpeMode.USB));
    failNth(isSwap, 1);

    await ctx.cycle();
    expect(ctx.sim.a).toEqual({ freqHz: 145800000, mode: "4" });
    await ctx.cycle();

    expect(ctx.sim.a).toEqual({ freqHz: 145800000, mode: "4" });
    expect(ctx.sim.b).toEqual({ freqHz: 435000000, mode: "2" });
  });

  it("設定に失敗した場合は、VFOを元に戻し、次の周期に再送すること", async () => {
    await startSatelliteMode();
    await ctx.controller.setMode(upMode(OpeMode.USB));
    failNth(isSetMode, 1);

    await ctx.cycle();
    expect(ctx.sim.a.freqHz).toBe(145800000);
    await ctx.cycle();

    expect(ctx.sim.b).toEqual({ freqHz: 435000000, mode: "2" });
  });

  it("元に戻せなかった場合は、戻すまで自動通知を無視し、次の周期に、戻してから設定すること", async () => {
    await startSatelliteMode();
    await ctx.controller.setMode(upMode(OpeMode.USB));
    failNth(isSwap, 2);
    await ctx.cycle();
    expect(ctx.sim.a.freqHz).toBe(435000000);
    await vi.advanceTimersByTimeAsync(1000);
    await ctx.serial().emitRecvAscii(ctx.sim.notifyFreqA(435000000));
    expect(ctx.freqData()).toEqual([]);

    await ctx.controller.setFreq(down(RX));
    await ctx.cycle();

    expect(ctx.sim.a).toEqual({ freqHz: RX, mode: "4" });
    expect(ctx.sim.b).toEqual({ freqHz: 435000000, mode: "2" });
  });

  it("元に戻せなかった状態で送信中になった場合は、VFOを入れ替えず、受信に戻ってから戻すこと", async () => {
    await startSatelliteMode();
    await ctx.controller.setMode(upMode(OpeMode.USB));
    failNth(isSwap, 2);
    await ctx.cycle();
    ctx.sim.txState = "1";
    await ctx.controller.setFreq(down(RX));

    await ctx.cycle();
    expect(ctx.sim.a.freqHz).toBe(435000000);
    ctx.sim.txState = "0";
    await ctx.cycle();

    expect(ctx.sim.a.freqHz).toBe(RX);
  });

  it("元に戻せなかった状態で停止した場合は、戻してから切断すること", async () => {
    await startSatelliteMode();
    await ctx.controller.setMode(upMode(OpeMode.USB));
    failNth(isSwap, 2);
    await ctx.cycle();

    await ctx.run(ctx.controller.stop());

    expect(ctx.sim.a.freqHz).toBe(145800000);
    expect(ctx.sim.isAutoInfo).toBe(false);
  });
});
