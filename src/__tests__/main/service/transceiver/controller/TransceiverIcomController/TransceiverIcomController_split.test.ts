import Constant from "@/common/Constant.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bcd,
  CIV_IC9100,
  createIcomContext,
  disposeIcomContext,
  runOneCycle,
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

// コマンド（コマンド部の16進数文字列）
const VFO_A = "0700";
const VFO_B = "0701";
const SPLIT_ON = "0f01";
const SPLIT_OFF = "0f00";
const TX_STATUS = "1c00";

let ctx: IcomTestContext;

afterEach(async () => {
  await disposeIcomContext(ctx);
});

/**
 * 接続する（この時点では、サテライトモードOff）
 */
async function start(model: "IC-9700" | "IC-9100" = "IC-9700") {
  ctx =
    model === "IC-9700"
      ? createIcomContext({ transceiverId: Constant.Transceiver.TransceiverId.ICOM_IC9700 })
      : createIcomContext({
          civAddress: CIV_IC9100,
          transceiverId: Constant.Transceiver.TransceiverId.ICOM_IC9100,
        });
  await startAndClear(ctx);
}

/**
 * 接続してSPLITにし、最初の定期処理までを済ませて、履歴をクリアする
 */
async function startSplit(model: "IC-9700" | "IC-9100" = "IC-9700") {
  await start(model);
  expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(true);
  await runOneCycle(ctx);
  clear();
}

function clear() {
  ctx.serial().clearSent();
  ctx.freqCb.mockClear();
  ctx.modeCb.mockClear();
  ctx.waitCb.mockClear();
}

const freqData = () => ctx.freqCb.mock.calls.map(([res]) => res.data);
const modeData = () => ctx.modeCb.mock.calls.map(([res]) => res.data);

describe("TransceiverIcomController SPLIT：モードの切り替え", () => {
  it("送信状態の確認→サテライトモードOff→メインバンド→VFO A→SPLIT Onの順に送信すること", async () => {
    await start();

    expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(true);

    const bodies = ctx.sentBodies();
    const order = [TX_STATUS, "165a00", "07d0", VFO_A, SPLIT_ON].map((body) => bodies.indexOf(body));
    expect(order.every((idx) => idx >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(ctx.sim.isSplit).toBe(true);
    expect(ctx.sim.isVfoA).toBe(true);
  });

  it("現在のメインバンドの周波数・運用モードを、Rx（ダウンリンク）として通知すること", async () => {
    await start();

    await ctx.controller.setSatelliteMode(SPLIT);
    await runOneCycle(ctx);

    expect(freqData()).toEqual([{ downlinkHz: 435000000, downlinkMode: "" }]);
    expect(modeData()).toEqual([{ downlinkHz: null, downlinkMode: Constant.Transceiver.OpeMode.FM }]);
  });

  it("SATELLITEからSPLITに切り替えると、サテライトモードがOffになること", async () => {
    await start();
    await ctx.controller.setSatelliteMode(SATELLITE);

    expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(true);

    expect(ctx.sim.isSatelliteMode).toBe(false);
    expect(ctx.sim.isMain).toBe(true);
    expect(ctx.sim.isSplit).toBe(true);
  });

  it("Rxのバンドがメインバンドと異なる場合は、メイン/サブを入れ替えてからSPLITにすること", async () => {
    await start();
    await ctx.controller.setFreq({ downlinkHz: 145825000, downlinkMode: "" });

    expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(true);

    const bodies = ctx.sentBodies();
    expect(bodies.indexOf("07b0")).toBeGreaterThan(0);
    expect(bodies.indexOf("07b0")).toBeLessThan(bodies.indexOf(SPLIT_ON));
    expect(ctx.sim.main.freqHz).toBe(145900000);
    expect(ctx.sim.isSplit).toBe(true);
    expect(ctx.sim.isVfoA).toBe(true);
  });

  it("既に要求されているTxの周波数・運用モードを、次の定期処理で必ず送信すること", async () => {
    await start();
    await ctx.controller.setFreq({ uplinkHz: 435300000, uplinkMode: "" });
    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "USB" });
    await ctx.controller.setSatelliteMode(SPLIT);

    await runOneCycle(ctx);

    expect(ctx.sim.mainVfoB).toEqual({ freqHz: 435300000, mode: "01", dataMode: "00" });
  });

  it.each([
    ["送信中の", (body: number[]) => (body[0] === 0x1c ? [ctx.sim.frame("1c0001")] : undefined)],
    ["送信状態を取得できない", (body: number[]) => (body[0] === 0x1c ? [ctx.sim.ng()] : undefined)],
  ])("%s場合は、無線機の設定を変えずにfalseを返すこと", async (_name, override) => {
    await start();
    ctx.sim.override = override;

    const promise = ctx.controller.setSatelliteMode(SPLIT);
    await vi.advanceTimersByTimeAsync(200);

    expect(await promise).toBe(false);
    expect(ctx.sentBodies()).toEqual([TX_STATUS]);
  });

  it("SPLIT OnがNGの場合は、falseを返し、Offの状態に戻すこと", async () => {
    await start();
    ctx.sim.override = (body) => (body[0] === 0x0f && body[1] === 0x01 ? [ctx.sim.ng()] : undefined);

    expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(false);

    expect(ctx.sentBodies()).toContain(SPLIT_OFF);
    clear();
    // Offの状態のため、Offの設定はスキップされる
    expect(await ctx.controller.setSatelliteMode(UNSET)).toBe(true);
    expect(ctx.sentBodies()).toEqual([]);
  });

  it("SPLIT Onに応答がない場合は、再送した上でfalseを返すこと", async () => {
    await start();
    ctx.sim.override = (body) => (body[0] === 0x0f && body[1] === 0x01 ? [] : undefined);

    const promise = ctx.controller.setSatelliteMode(SPLIT);
    await vi.advanceTimersByTimeAsync(500);

    expect(await promise).toBe(false);
    expect(ctx.sentBodies().filter((body) => body === SPLIT_ON)).toHaveLength(3);
  });

  it("SPLIT Onの応答を待つ間にトランシーブのデータを受信しても、応答と取り違えないこと", async () => {
    await start();
    ctx.sim.override = (body) =>
      body[0] === 0x0f && body[1] === 0x01 ? [ctx.sim.transceiveFreqFrame(435000000), ctx.sim.ok()] : undefined;

    expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(true);
  });

  it.each([
    ["Off", UNSET],
    ["SATELLITE", SATELLITE],
  ])("SPLITから%sにすると、VFO Aを選択してSPLIT Offを送信すること", async (_name, mode) => {
    await startSplit();

    expect(await ctx.controller.setSatelliteMode(mode)).toBe(true);

    const bodies = ctx.sentBodies();
    expect(bodies.slice(0, 4)).toEqual([TX_STATUS, VFO_A, SPLIT_OFF, mode === SATELLITE ? "165a01" : "165a00"]);
    expect(ctx.sim.isSplit).toBe(false);
  });

  it("送信中にSPLITを終了した場合は、受信に戻るまでSPLITをOffにせず、戻った後の定期処理でOffにすること", async () => {
    await startSplit();
    ctx.sim.isTransmitting = true;

    await ctx.controller.setSatelliteMode(UNSET);
    await runOneCycle(ctx);
    expect(ctx.sentBodies()).not.toContain(SPLIT_OFF);
    expect(ctx.sim.isSplit).toBe(true);

    ctx.sim.isTransmitting = false;
    await runOneCycle(ctx);
    expect(ctx.sim.isSplit).toBe(false);
  });

  it.each([
    ["応答しない", () => []],
    ["NGを返す", () => [ctx.sim.ng()]],
  ])(
    "SPLITの終了時に、無線機が送信状態の取得に%s場合は、SPLITをOffにせず、取得できた後の定期処理でOffにすること",
    async (_name, reply) => {
      await startSplit();
      ctx.sim.override = (body) => (body[0] === 0x1c ? reply() : undefined);

      const promise = ctx.controller.setSatelliteMode(UNSET);
      await vi.advanceTimersByTimeAsync(500);
      await promise;
      await runOneCycle(ctx);
      expect(ctx.sentBodies()).not.toContain(VFO_A);
      expect(ctx.sentBodies()).not.toContain(SPLIT_OFF);

      ctx.sim.override = null;
      await vi.advanceTimersByTimeAsync(500);
      await runOneCycle(ctx);
      expect(ctx.sim.isSplit).toBe(false);
    }
  );

  it.each([
    ["SPLIT", false],
    ["SPLITのOffを保留中のOff", true],
  ])(
    "送信中に%sからSATELLITEにすると、falseを返してOffの状態にし、受信に戻った後にSPLITをOffにすること",
    async (_name, isOffFirst) => {
      await startSplit();
      ctx.sim.isTransmitting = true;
      if (isOffFirst) {
        await ctx.controller.setSatelliteMode(UNSET);
      }

      expect(await ctx.controller.setSatelliteMode(SATELLITE)).toBe(false);
      await runOneCycle(ctx);
      expect(ctx.sentBodies()).not.toContain("165a01");
      expect(ctx.sentBodies()).not.toContain(SPLIT_OFF);

      ctx.sim.isTransmitting = false;
      await runOneCycle(ctx);
      expect(ctx.sim.isSplit).toBe(false);

      // SPLITをOffにした後は、SATELLITEにできる
      expect(await ctx.controller.setSatelliteMode(SATELLITE)).toBe(true);
      expect(ctx.sim.isSatelliteMode).toBe(true);
    }
  );

  it.each([
    ["応答がない", () => []],
    ["NGの", () => [ctx.sim.ng()]],
  ])("接続時のSPLIT Offに%s場合は、定期処理で再試行すること", async (_name, reply) => {
    ctx = createIcomContext({ transceiverId: Constant.Transceiver.TransceiverId.ICOM_IC9700 });
    // 前回の異常終了などで、SPLITのまま残っている
    ctx.sim.isSplit = true;
    ctx.sim.override = (body) => (body[0] === 0x0f ? reply() : undefined);

    const promise = ctx.controller.start();
    await vi.advanceTimersByTimeAsync(500);
    await promise;
    expect(ctx.sim.isSplit).toBe(true);

    ctx.sim.override = null;
    await runOneCycle(ctx);
    expect(ctx.sim.isSplit).toBe(false);
  });

  it.each([
    ["受信中", false],
    ["送信中", true],
  ])(
    "無線機がSATELLITEのまま%sに接続した場合は、受信中にSATELLITE、SPLITの順にOffにし、SATELLITEにできること",
    async (_name, isTransmitting) => {
      ctx = createIcomContext({ transceiverId: Constant.Transceiver.TransceiverId.ICOM_IC9700 });
      ctx.sim.isSatelliteMode = true;
      ctx.sim.isSplit = true;
      ctx.sim.isTransmitting = isTransmitting;

      await ctx.controller.start();
      if (isTransmitting) {
        await runOneCycle(ctx);
        expect(ctx.sentBodies()).not.toContain("165a00");
        expect(ctx.sim.isSatelliteMode).toBe(true);
        ctx.sim.isTransmitting = false;
        await runOneCycle(ctx);
      }
      expect(ctx.sim.isSatelliteMode).toBe(false);
      expect(ctx.sim.isSplit).toBe(false);

      expect(await ctx.controller.setSatelliteMode(SATELLITE)).toBe(true);
      expect(ctx.sim.isSatelliteMode).toBe(true);
    }
  );

  it("SATELLITEのまま接続し、SATELLITEをOffにできない場合は保留し、定期処理で再試行すること", async () => {
    ctx = createIcomContext({ transceiverId: Constant.Transceiver.TransceiverId.ICOM_IC9700 });
    ctx.sim.isSatelliteMode = true;
    ctx.sim.override = (body) => (body[0] === 0x16 && body[2] === 0x00 ? [ctx.sim.ng()] : undefined);

    await ctx.controller.start();
    expect(ctx.sim.isSatelliteMode).toBe(true);

    ctx.sim.override = null;
    await runOneCycle(ctx);
    expect(ctx.sim.isSatelliteMode).toBe(false);
  });

  it.each([
    ["1回だけ応答しない場合は、接続時に", 1, () => []],
    ["応答しない場合は、取得できた後の定期処理で", Infinity, () => []],
    ["NGを返す場合は、取得できた後の定期処理で", Infinity, () => [ctx.sim.ng()]],
  ])(
    "SATELLITEのまま接続し、SATELLITEかの取得に無線機が%s、SATELLITEをOffにすること",
    async (_name, failCount, reply) => {
      ctx = createIcomContext({ transceiverId: Constant.Transceiver.TransceiverId.ICOM_IC9700 });
      ctx.sim.isSatelliteMode = true;
      let count = 0;
      ctx.sim.override = (body) => {
        if (body[0] === 0x16 && body[1] === 0x5a && body.length === 2 && count < failCount) {
          count += 1;
          return reply();
        }
        // SATELLITE中でも、SPLIT OffにOKを返す無線機を想定する
        return body[0] === 0x0f ? [ctx.sim.ok()] : undefined;
      };

      const promise = ctx.controller.start();
      await vi.advanceTimersByTimeAsync(900);
      await promise;

      if (failCount === Infinity) {
        clear();
        await runOneCycle(ctx);
        await vi.advanceTimersByTimeAsync(500);
        // 取得できない間は、VFOとSPLITを操作しない
        expect(ctx.sentBodies()).toContain("165a");
        expect(ctx.sentBodies()).not.toContain(VFO_A);
        expect(ctx.sentBodies()).not.toContain(SPLIT_OFF);
        expect(ctx.sim.isSatelliteMode).toBe(true);

        ctx.sim.override = null;
        await runOneCycle(ctx);
        await runOneCycle(ctx);
      }
      expect(ctx.sim.isSatelliteMode).toBe(false);
    }
  );

  it("送信中にSPLITからOffにすると、送信状態の確認以外は何も送信せず、受信に戻った後にSPLITをOffにして、周波数・運用モードを読み取ること", async () => {
    await startSplit();
    ctx.sim.isTransmitting = true;

    expect(await ctx.controller.setSatelliteMode(UNSET)).toBe(true);
    await runOneCycle(ctx);
    expect(ctx.sentBodies().length).toBeGreaterThan(0);
    expect(ctx.sentBodies().every((body) => body === TX_STATUS)).toBe(true);

    ctx.sim.isTransmitting = false;
    await runOneCycle(ctx);
    expect(ctx.sim.isSplit).toBe(false);
    expect(ctx.sentBodies().slice(ctx.sentBodies().indexOf(SPLIT_OFF))).toEqual(expect.arrayContaining(["03", "04"]));
  });

  it("無線機の電源がOffのまま接続した場合は、切断せず、無線機から受信した後にSPLITをOffにすること", async () => {
    ctx = createIcomContext({ transceiverId: Constant.Transceiver.TransceiverId.ICOM_IC9700 });
    ctx.sim.isSplit = true;
    ctx.sim.muted = true;
    const promise = ctx.controller.start();
    await vi.advanceTimersByTimeAsync(8000);
    await promise;
    expect(ctx.controller.isReady()).toBe(true);

    // 電源を入れ、ダイヤルを操作する
    ctx.sim.muted = false;
    await ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435010000));
    await vi.advanceTimersByTimeAsync(4000);
    await settle();

    expect(ctx.sim.isSplit).toBe(false);
    expect(ctx.controller.isReady()).toBe(true);
  });

  it("SPLITのまま停止すると、SPLIT Offを送信してから切断すること", async () => {
    await startSplit();

    await ctx.controller.stop();

    expect(ctx.sentBodies()).toEqual([TX_STATUS, VFO_A, SPLIT_OFF]);
    expect(ctx.sim.isSplit).toBe(false);
    expect(ctx.controller.isReady()).toBe(false);
  });

  it("IC-9100でもSPLITにできること", async () => {
    await start("IC-9100");

    expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(true);

    expect(ctx.sim.isSplit).toBe(true);
  });
});

describe("TransceiverIcomController SPLIT：定期処理", () => {
  it("IC-9700：Rxは選択中のVFO A、TxはVFOを切り替えずにVFO Bへ設定すること", async () => {
    await startSplit();
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "FM-D" });

    await runOneCycle(ctx);

    expect(ctx.sentBodies()).toEqual([
      TX_STATUS,
      `00${bcd(435100000)}`,
      "04",
      "07d2",
      "1a06",
      "1a06",
      `2501${bcd(435200000)}`,
      "2601050101",
    ]);
    expect(ctx.sim.main.freqHz).toBe(435100000);
    expect(ctx.sim.mainVfoB).toEqual({ freqHz: 435200000, mode: "05", dataMode: "01" });
    // サブバンドは操作しない
    expect(ctx.sim.sub.freqHz).toBe(145900000);
  });

  it("IC-9100：Txは、送信状態を再確認し、VFO Bに切り替えて設定した後、VFO Aに戻すこと", async () => {
    await startSplit("IC-9100");
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "USB" });

    await runOneCycle(ctx);

    expect(ctx.sentBodies()).toEqual([TX_STATUS, TX_STATUS, VFO_B, `00${bcd(435200000)}`, "0601", "1a060000", VFO_A]);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200000);
    expect(ctx.sim.main.freqHz).toBe(435000000);
    expect(ctx.sim.isVfoA).toBe(true);
  });

  it("更新がない周期では、コマンドを送信しないこと", async () => {
    await startSplit();

    await runOneCycle(ctx);
    await runOneCycle(ctx);

    expect(ctx.sentBodies()).toEqual([]);
  });

  it.each(["IC-9700", "IC-9100"] as const)(
    "%s：送信中は、何も書き込まず、受信に戻った周期に最新の要求を送信すること",
    async (model) => {
      await startSplit(model);
      ctx.sim.isTransmitting = true;
      await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
      await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
      await runOneCycle(ctx);
      await ctx.controller.setFreq({ uplinkHz: 435201000, uplinkMode: "" });
      await runOneCycle(ctx);
      expect(ctx.sentBodies()).toEqual([TX_STATUS, TX_STATUS]);

      ctx.sim.isTransmitting = false;
      await runOneCycle(ctx);

      expect(ctx.sim.main.freqHz).toBe(435100000);
      expect(ctx.sim.mainVfoB.freqHz).toBe(435201000);
    }
  );

  it("送信状態を取得できない周期は、何も書き込まないこと", async () => {
    await startSplit();
    ctx.sim.override = (body) => (body[0] === 0x1c ? [] : undefined);
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });

    await runOneCycle(ctx);
    await vi.advanceTimersByTimeAsync(200);

    expect(ctx.sentBodies()).toEqual([TX_STATUS]);
  });

  it("IC-9100：Rxの処理中に送信が始まった場合は、VFO Bに切り替えないこと", async () => {
    await startSplit("IC-9100");
    let count = 0;
    ctx.sim.override = (body) => {
      if (body[0] !== 0x1c) return undefined;
      count += 1;
      return [ctx.sim.frame(count === 1 ? "1c0000" : "1c0001")];
    };
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });

    await runOneCycle(ctx);

    expect(ctx.sentBodies()).toEqual([TX_STATUS, TX_STATUS]);
  });

  it("IC-9100：VFO Aに戻せなかった場合は、次の周期に、他の処理より先にVFO Aを選択し直すこと", async () => {
    await startSplit("IC-9100");
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    ctx.sim.override = (body) => (body[0] === 0x07 && body[1] === 0x00 ? [ctx.sim.ng()] : undefined);
    await runOneCycle(ctx);
    expect(ctx.sim.isVfoA).toBe(false);

    // 戻せるまでは、Rxの周波数をVFO Bに書き込まない
    clear();
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sentBodies()).toEqual([TX_STATUS, VFO_A]);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200000);

    clear();
    ctx.sim.override = null;
    await runOneCycle(ctx);
    expect(ctx.sentBodies().slice(0, 3)).toEqual([TX_STATUS, VFO_A, `00${bcd(435100000)}`]);
    expect(ctx.sim.main.freqHz).toBe(435100000);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200000);
  });

  it("IC-9100：Txの変化が閾値（FMは500Hz、SSBは50Hz）未満の場合は、送信しないこと", async () => {
    await startSplit("IC-9100");
    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "FM" });
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    await runOneCycle(ctx);

    await ctx.controller.setFreq({ uplinkHz: 435200499, uplinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200000);
    await ctx.controller.setFreq({ uplinkHz: 435200500, uplinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200500);

    // 運用モードを変更した場合は、変化が小さくても送信する
    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "USB" });
    await ctx.controller.setFreq({ uplinkHz: 435200510, uplinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200510);

    await ctx.controller.setFreq({ uplinkHz: 435200559, uplinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200510);
    await ctx.controller.setFreq({ uplinkHz: 435200560, uplinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200560);
  });

  it("IC-9700：Txの小さな変化も送信すること（間引かない）", async () => {
    await startSplit();
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    await runOneCycle(ctx);
    await ctx.controller.setFreq({ uplinkHz: 435200001, uplinkMode: "" });
    await runOneCycle(ctx);

    expect(ctx.sim.mainVfoB.freqHz).toBe(435200001);
  });

  it("IC-9700：Txの設定がNGの場合は、要求を残し、次の周期に再試行すること", async () => {
    await startSplit();
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    ctx.sim.override = (body) => (body[0] === 0x25 ? [ctx.sim.ng()] : undefined);
    await runOneCycle(ctx);
    ctx.sim.override = null;

    await runOneCycle(ctx);

    expect(ctx.sim.mainVfoB.freqHz).toBe(435200000);
  });

  it("Rxが別のバンドに変わった場合は、メイン/サブを入れ替え、VFO A・SPLIT・Txを設定し直すこと", async () => {
    await startSplit();
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    await runOneCycle(ctx);
    clear();

    await ctx.controller.setFreq({ downlinkHz: 145825000, downlinkMode: "" });
    await ctx.controller.setFreq({ uplinkHz: 145990000, uplinkMode: "" });
    await runOneCycle(ctx);
    await runOneCycle(ctx);

    expect(ctx.sentBodies().filter((body) => body === "07b0")).toHaveLength(1);
    expect(ctx.sim.main.freqHz).toBe(145825000);
    expect(ctx.sim.mainVfoB.freqHz).toBe(145990000);
    expect(ctx.sim.isSplit).toBe(true);
    expect(ctx.sim.isVfoA).toBe(true);
  });

  it("メイン/サブのどちらにもRxのバンドがない場合も、入れ替えを繰り返さないこと", async () => {
    await start();
    ctx.sim.sub.freqHz = 1295000000;
    await ctx.controller.setSatelliteMode(SPLIT);
    await ctx.controller.setFreq({ downlinkHz: 145825000, downlinkMode: "" });
    await runOneCycle(ctx);
    clear();

    await ctx.controller.setFreq({ downlinkHz: 145825100, downlinkMode: "" });
    await runOneCycle(ctx);

    expect(ctx.sentBodies()).not.toContain("07b0");
    expect(ctx.sim.main.freqHz).toBe(145825100);
  });
});

describe("TransceiverIcomController SPLIT：無線機側の操作", () => {
  it("トランシーブで受信した周波数・運用モードは、Rx（ダウンリンク）として通知すること", async () => {
    await startSplit();

    await ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435150000));
    await ctx.serial().emitRecv(ctx.sim.transceiveModeFrame("01"));
    await settle();

    expect(freqData()).toEqual([{ downlinkHz: 435150000, downlinkMode: "" }]);
    expect(modeData()).toEqual([{ downlinkHz: null, downlinkMode: Constant.Transceiver.OpeMode.USB }]);
  });

  it("送信中に受信した周波数・運用モードは、Txのもののため、通知も送信の一時停止もしないこと", async () => {
    await startSplit();
    ctx.sim.isTransmitting = true;

    await ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435500000));
    await ctx.serial().emitRecv(ctx.sim.transceiveModeFrame("01"));
    await settle();

    expect(ctx.freqCb).not.toHaveBeenCalled();
    expect(ctx.modeCb).not.toHaveBeenCalled();
    expect(ctx.waitCb).not.toHaveBeenCalled();
  });

  it("受信に戻ったときに届く、送信前と同じRxの通知は、ダイヤル操作とみなさず、保留中の最新のRxを次の周期に送信すること", async () => {
    await startSplit();
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
    await runOneCycle(ctx);
    // 送信中も、画面側ではドップラーシフト補正が進む
    ctx.sim.isTransmitting = true;
    await ctx.controller.setFreq({ downlinkHz: 435099400, downlinkMode: "" });
    await runOneCycle(ctx);
    ctx.freqCb.mockClear();
    ctx.modeCb.mockClear();
    ctx.waitCb.mockClear();

    ctx.sim.isTransmitting = false;
    await ctx.serial().emitRecv(ctx.sim.transceiveModeFrame(ctx.sim.main.mode));
    await ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435100000));
    await settle();

    expect(ctx.freqCb).not.toHaveBeenCalled();
    expect(ctx.modeCb).not.toHaveBeenCalled();
    expect(ctx.waitCb.mock.calls.filter(([res]) => res.data === true)).toEqual([]);

    await runOneCycle(ctx);
    expect(ctx.sim.main.freqHz).toBe(435099400);
  });

  it("ダイヤルで動かした後、元のRxに戻した場合は、どちらも操作として通知すること", async () => {
    await startSplit();
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
    await runOneCycle(ctx);
    ctx.freqCb.mockClear();

    await ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435101000));
    await settle();
    await ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435100000));
    await settle();

    expect(freqData()).toEqual([
      { downlinkHz: 435101000, downlinkMode: "" },
      { downlinkHz: 435100000, downlinkMode: "" },
    ]);
  });

  it("運用モードが同じでも、データモードが変わった場合は、操作とみなして送信を一時停止すること", async () => {
    await startSplit();
    ctx.sim.main.dataMode = "01";

    await ctx.serial().emitRecv(ctx.sim.transceiveModeFrame(ctx.sim.main.mode));
    await settle();

    clear();
    await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sentBodies()).toEqual([]);
  });

  it("送信状態を確認できない場合は通知せず、次の周期でRxを読み取り直すこと", async () => {
    await startSplit();
    ctx.sim.main.freqHz = 435150000;
    ctx.sim.override = (body) => (body[0] === 0x1c ? [] : undefined);
    void ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(435150000));
    await vi.advanceTimersByTimeAsync(200);
    expect(ctx.freqCb).not.toHaveBeenCalled();
    ctx.sim.override = null;

    await runOneCycle(ctx);

    expect(freqData()).toEqual([{ downlinkHz: 435150000, downlinkMode: "" }]);
  });

  it("サブバンドの操作は、Rx/Txのいずれにも反映しないこと", async () => {
    await startSplit();
    ctx.sim.isMain = false;

    await ctx.serial().emitRecv(ctx.sim.transceiveFreqFrame(145950000));
    await settle();

    expect(ctx.freqCb).not.toHaveBeenCalled();
  });
});

describe("TransceiverIcomController SPLIT：Auto On / Auto Off", () => {
  it.each(["IC-9700", "IC-9100"] as const)(
    "%s：VFO AにRx、VFO BにTxの周波数・運用モードとトーンを設定し、VFO Aに戻すこと",
    async (model) => {
      await startSplit(model);

      await ctx.controller.initAutoOn(435200000, 435100000, "FM", "USB-D", 88.5);

      expect(ctx.sim.main).toEqual({ freqHz: 435100000, mode: "01", dataMode: "01" });
      expect(ctx.sim.mainVfoB).toEqual({ freqHz: 435200000, mode: "05", dataMode: "00" });
      expect(ctx.sim.toneA).toBe("0");
      expect(ctx.sim.toneB).toBe("000885");
      expect(ctx.sim.isVfoA).toBe(true);
      expect(ctx.sentBodies()).not.toContain("07d1");
      // 設定済みのため、次の周期では送信しない
      clear();
      await runOneCycle(ctx);
      expect(ctx.sentBodies()).toEqual([]);
    }
  );

  it("TxがFM系以外の場合は、トーンをOffにすること", async () => {
    await startSplit();
    ctx.sim.toneB = "1";

    await ctx.controller.initAutoOn(435200000, 435100000, "USB", "USB", 88.5);

    expect(ctx.sim.toneB).toBe("0");
  });

  it("送信中は何も書き込まず、受信に戻った後の定期処理で、周波数・運用モード・トーンを設定すること", async () => {
    await startSplit();
    ctx.sim.isTransmitting = true;

    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "USB", 67);
    expect(ctx.sentBodies()).toEqual([TX_STATUS]);

    ctx.sim.isTransmitting = false;
    await runOneCycle(ctx);
    expect(ctx.sim.main).toEqual({ freqHz: 435100000, mode: "01", dataMode: "00" });
    expect(ctx.sim.mainVfoB).toEqual({ freqHz: 435200000, mode: "05", dataMode: "00" });
    expect(ctx.sim.toneB).toBe("000670");
  });

  it.each([
    ["前回と異なる", 435100000],
    ["前回と同じ", 435150000],
  ])(
    "送信中にSPLITからOffにしてAuto Onした場合は、何も書き込まず、受信に戻った後に、%sRxの周波数・運用モードを設定すること",
    async (_name, rxFreqHz) => {
      await startSplit();
      await ctx.controller.setFreq({ downlinkHz: 435150000, downlinkMode: "" });
      await runOneCycle(ctx);
      // 前回と同じ値の要求でも送信されることを確認するため、無線機側の値をずらしておく
      ctx.sim.main.freqHz = 435000000;
      ctx.sim.isTransmitting = true;
      await ctx.controller.setSatelliteMode(UNSET);
      const txBefore = { ...ctx.sim.mainVfoB };
      clear();

      await ctx.controller.initAutoOn(rxFreqHz, rxFreqHz, "USB", "USB", null);
      await runOneCycle(ctx);
      expect(ctx.sentBodies().every((body) => body === TX_STATUS)).toBe(true);
      expect(ctx.sim.mainVfoB).toEqual(txBefore);

      ctx.sim.isTransmitting = false;
      await runOneCycle(ctx);
      expect(ctx.sim.isSplit).toBe(false);
      expect(ctx.sim.main).toEqual({ freqHz: rxFreqHz, mode: "01", dataMode: "00" });
      expect(ctx.sim.mainVfoB).toEqual(txBefore);
    }
  );

  it("SPLITのOffを保留中でも、受信に戻っていれば、Auto OnでSPLITをOffにしてからRxを設定すること", async () => {
    await startSplit();
    ctx.sim.isTransmitting = true;
    await ctx.controller.setSatelliteMode(UNSET);
    ctx.sim.isTransmitting = false;

    await ctx.controller.initAutoOn(435100000, 435100000, "USB", "USB", null);

    expect(ctx.sim.isSplit).toBe(false);
    expect(ctx.sim.main).toEqual({ freqHz: 435100000, mode: "01", dataMode: "00" });
  });

  it("設定できないトーン周波数の場合は、定期処理を止めずに破棄し、VFO Aに戻すこと", async () => {
    await startSplit();

    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 1000);

    expect(ctx.sim.isVfoA).toBe(true);
    clear();
    await runOneCycle(ctx);
    expect(ctx.sentBodies()).toEqual([]);
  });

  it("autoOff：サブバンドではなく、VFO BのトーンをOffにすること", async () => {
    await startSplit();
    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
    clear();

    await ctx.controller.autoOff();

    expect(ctx.sentBodies()).toEqual([TX_STATUS, TX_STATUS, VFO_B, "164200", VFO_A]);
    expect(ctx.sim.toneB).toBe("0");
  });

  it("autoOff：送信中にSPLITからOffにした後の場合は、何も書き込まず、受信に戻った後に、VFO BのトーンとSPLITをOffにすること", async () => {
    await startSplit();
    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
    ctx.sim.isTransmitting = true;
    await ctx.controller.setSatelliteMode(UNSET);
    clear();

    await ctx.controller.autoOff();
    await runOneCycle(ctx);
    expect(ctx.sentBodies().length).toBeGreaterThan(0);
    expect(ctx.sentBodies().every((body) => body === TX_STATUS)).toBe(true);
    expect(ctx.sim.toneB).toBe("000670");

    ctx.sim.isTransmitting = false;
    await runOneCycle(ctx);
    expect(ctx.sim.toneB).toBe("0");
    expect(ctx.sim.isSplit).toBe(false);
    expect(ctx.sim.isVfoA).toBe(true);
  });

  it("autoOff：SPLITのOffとトーンのOffを保留したまま、SPLITに戻した場合は、定期処理でトーンをOffにすること", async () => {
    await startSplit();
    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
    ctx.sim.isTransmitting = true;
    await ctx.controller.setSatelliteMode(UNSET);
    await ctx.controller.autoOff();
    ctx.sim.isTransmitting = false;

    expect(await ctx.controller.setSatelliteMode(SPLIT)).toBe(true);
    await runOneCycle(ctx);

    expect(ctx.sim.toneB).toBe("0");
    expect(ctx.sim.isSplit).toBe(true);
  });

  it.each([
    ["受信中", false],
    ["送信中", true],
  ])(
    "autoOff：%sに、続けてSPLITをOffにした場合も、受信中にVFO BのトーンをOffにすること",
    async (_name, isTransmitting) => {
      await startSplit();
      await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
      ctx.sim.isTransmitting = isTransmitting;

      await ctx.controller.autoOff();
      await ctx.controller.setSatelliteMode(UNSET);
      expect(ctx.sim.toneB).toBe(isTransmitting ? "000670" : "0");

      ctx.sim.isTransmitting = false;
      await runOneCycle(ctx);
      expect(ctx.sim.toneB).toBe("0");
      expect(ctx.sim.isSplit).toBe(false);
    }
  );

  it.each([
    ["1回だけ失敗した場合は、次の周期でトーンをOffにしてから", 1, "0"],
    ["失敗し続ける場合は、3回でトーンのOffを諦めて", Infinity, "000670"],
  ])("保留しているトーンのOffに%s、SPLITをOffにすること", async (_name, failCount, expectedTone) => {
    await startSplit();
    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
    ctx.sim.isTransmitting = true;
    await ctx.controller.autoOff();
    await ctx.controller.setSatelliteMode(UNSET);
    ctx.sim.isTransmitting = false;
    let count = 0;
    ctx.sim.override = (body) => {
      if (body[0] === 0x16 && body[1] === 0x42 && count < failCount) {
        count += 1;
        return [ctx.sim.ng()];
      }
      return undefined;
    };

    const tryCount = Math.min(failCount + 1, 3);
    for (let i = 1; i <= tryCount; i++) {
      expect(ctx.sim.isSplit).toBe(true);
      await runOneCycle(ctx);
      expect(ctx.sim.isVfoA).toBe(true);
    }

    expect(ctx.sim.isSplit).toBe(false);
    expect(ctx.sim.toneB).toBe(expectedTone);
  });

  it("Auto On中にSPLITからOffにするとVFO BのトーンをOffにし、SPLITに戻すとトーンを設定し直すこと", async () => {
    await startSplit();
    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
    expect(ctx.sim.toneB).toBe("000670");

    await ctx.controller.setSatelliteMode(UNSET);
    expect(ctx.sim.toneB).toBe("0");
    expect(ctx.sim.isSplit).toBe(false);

    await ctx.controller.setSatelliteMode(SPLIT);
    await runOneCycle(ctx);
    expect(ctx.sim.toneB).toBe("000670");

    // Auto Offの後は、SPLITに戻しても設定しない
    await ctx.controller.autoOff();
    await ctx.controller.setSatelliteMode(UNSET);
    await ctx.controller.setSatelliteMode(SPLIT);
    await runOneCycle(ctx);
    expect(ctx.sim.toneB).toBe("0");
  });

  it("保留しているトーンのOffに失敗しても、停止する場合は、SPLITをOffにしてから切断すること", async () => {
    await startSplit();
    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
    ctx.sim.isTransmitting = true;
    await ctx.controller.autoOff();
    ctx.sim.isTransmitting = false;
    ctx.sim.override = (body) => (body[0] === 0x16 && body[1] === 0x42 ? [ctx.sim.ng()] : undefined);

    await ctx.controller.stop();

    expect(ctx.sentBodies()).toContain("164200");
    expect(ctx.sim.isSplit).toBe(false);
  });

  it("IC-9100：間引いたTx周波数は、Txの運用モードを変更したときに送信すること", async () => {
    await startSplit("IC-9100");
    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "FM" });
    await ctx.controller.setFreq({ uplinkHz: 435200000, uplinkMode: "" });
    await runOneCycle(ctx);
    await ctx.controller.setFreq({ uplinkHz: 435200499, uplinkMode: "" });
    await runOneCycle(ctx);
    expect(ctx.sim.mainVfoB.freqHz).toBe(435200000);

    await ctx.controller.setMode({ uplinkHz: null, uplinkMode: "USB" });
    await runOneCycle(ctx);

    expect(ctx.sim.mainVfoB).toEqual({ freqHz: 435200499, mode: "01", dataMode: "00" });
  });

  it("autoOff：送信中の場合は、受信に戻った後の定期処理で、トーンをOffにすること", async () => {
    await startSplit();
    await ctx.controller.initAutoOn(435200000, 435100000, "FM", "FM", 67);
    ctx.sim.isTransmitting = true;

    await ctx.controller.autoOff();
    expect(ctx.sim.toneB).toBe("000670");

    ctx.sim.isTransmitting = false;
    await runOneCycle(ctx);
    expect(ctx.sim.toneB).toBe("0");
  });
});
