import Constant from "@/common/Constant.js";
import { fireIpcEvent } from "@/main/main.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFt897Context,
  disposeYaesuContext,
  type YaesuTestContext,
} from "../../helpers/yaesuControllerTestUtil.js";
import FakeSerialComm from "../../helpers/FakeSerialComm.js";
import type { Ft897Simulator } from "../../helpers/YaesuRadioSimulators.js";

vi.mock("@/main/common/SerialComm.js", async () => ({
  default: (await import("../../helpers/FakeSerialComm.js")).default,
}));
vi.mock("@/main/main.js", () => ({ fireIpcEvent: vi.fn(), getMainWindow: vi.fn() }));
const mockWarn = vi.hoisted(() => vi.fn());
vi.mock("@/main/util/AppMainLogger.js", () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: mockWarn, error: vi.fn() },
}));
vi.mock("@/main/util/I18nUtil4Main.js", () => ({ default: { getMsg: vi.fn(() => "msg") } }));

// コマンド（16進数文字列）
const SPLIT_ON = "0000000002";
const SPLIT_OFF = "0000000082";
const TOGGLE_VFO = "0000000081";
const GET_TX_STATUS = "00000000f7";
const GET_FREQ_MODE = "0000000003";

/**
 * 周波数の設定コマンド（16進数文字列）を返す
 */
function freqCmd(freqHz: number): string {
  return Math.round(freqHz / 10)
    .toString()
    .padStart(8, "0")
    .concat("01");
}

/**
 * Tx VFOの設定コマンド列（送信状態の確認→VFO切替→設定→VFO切替）を返す
 */
function txOps(...cmds: string[]): string[] {
  return [GET_TX_STATUS, TOGGLE_VFO, ...cmds, TOGGLE_VFO];
}

describe("TransceiverYaesuController（FT-897）", () => {
  let ctx: YaesuTestContext<Ft897Simulator>;

  afterEach(async () => {
    await disposeYaesuContext(ctx);
    mockWarn.mockClear();
    vi.mocked(fireIpcEvent).mockClear();
  });

  /**
   * 開始し、サテライトモードOnにして、送信履歴等をクリアする
   */
  async function startSatelliteMode() {
    ctx = createFt897Context();
    await ctx.start();
    await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE));
    ctx.clear();
  }

  describe("start / stop", () => {
    it("機種定義のストップビット（2）でシリアルを開き、SPLIT Offを送信し、現在の周波数・モードを読み取ること", async () => {
      ctx = createFt897Context();

      await ctx.start();

      expect(ctx.serial().options).toEqual({ stopBits: 2 });
      expect(ctx.sentHex()).toEqual([SPLIT_OFF, GET_FREQ_MODE]);
    });

    it("起動時に読み取った周波数・モードを、サテライトモードOffのため、アップリンクとして通知し、送信の一時停止はしないこと", async () => {
      ctx = createFt897Context();

      await ctx.start();

      expect(ctx.freqData()).toEqual([{ uplinkHz: 145800000, uplinkMode: "" }]);
      expect(ctx.modeData()).toEqual([{ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM }]);
      expect(ctx.waitCb).not.toHaveBeenCalled();
    });

    it("isReadyは、接続中はtrue、停止後はfalseを返すこと。停止時に、FT-897は何も送信しないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      expect(ctx.controller.isReady()).toBe(true);
      ctx.clear();

      await ctx.run(ctx.controller.stop());

      expect(ctx.controller.isReady()).toBe(false);
      expect(ctx.sentHex()).toEqual([]);
    });
  });

  describe("Rxの設定と読み取り（サテライトモードOff）", () => {
    it("Rxの周波数・運用モードの要求は、定期処理で送信し、その周期は読み取りを行わないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();

      await ctx.controller.setFreq({ downlinkHz: 145900000, downlinkMode: "" });
      await ctx.controller.setMode({ downlinkHz: null, downlinkMode: Constant.Transceiver.OpeMode.USB });
      // 呼び出しただけでは送信しない
      expect(ctx.sentHex()).toEqual([]);

      await ctx.cycle();

      // モードの変更で周波数が動くため、モード→周波数の順に送信する
      expect(ctx.sentHex()).toEqual(["0100000007", freqCmd(145900000)]);
    });

    it("RSTが送信した値は、次の周期の読み取りで、無線機側の操作とは判定しないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      await ctx.controller.setFreq({ downlinkHz: 145900000, downlinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);
      expect(ctx.freqCb).not.toHaveBeenCalled();
      expect(ctx.waitCb).not.toHaveBeenCalled();
    });

    it("RSTが別のアマチュアバンドの周波数を設定した直後の読み取りを、VFOの切り替えと誤認しないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      await ctx.controller.setFreq({ downlinkHz: 435100000, downlinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.cycle();

      expect(mockWarn).not.toHaveBeenCalled();
      expect(ctx.freqCb).not.toHaveBeenCalled();
    });

    it("設定できない周波数（1200MHz帯）の要求は、送信せずに破棄し、再試行しないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();

      await ctx.controller.setFreq({ downlinkHz: 1265000000, downlinkMode: "" });
      await ctx.cycle();
      await ctx.cycle();

      // 1周期目：要求を破棄する（設定の周期のため、読み取りは行わない）。2周期目：読み取りのみ（再試行しない）
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);
      expect(ctx.freqCb).not.toHaveBeenCalled();
    });

    it("サテライトモードOffでは、Tx（アップリンク）の要求は送信しないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();

      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM });
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);
    });
  });

  describe("サテライトモード", () => {
    it("Onにすると、SPLIT Onを送信し、現在の周波数・モードを、ダウンリンクとして通知すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();

      const res = await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE));

      expect(res).toBe(true);
      expect(ctx.sentHex()).toEqual([SPLIT_ON, GET_FREQ_MODE]);
      expect(ctx.freqData()).toEqual([{ downlinkHz: 145800000, downlinkMode: "" }]);
      expect(ctx.modeData()).toEqual([{ downlinkHz: null, downlinkMode: Constant.Transceiver.OpeMode.FM }]);
      expect(ctx.sim.isSplit).toBe(true);
    });

    it("同じ値の場合は、何も送信せずtrueを返すこと", async () => {
      await startSatelliteMode();

      const res = await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE));

      expect(res).toBe(true);
      expect(ctx.sentHex()).toEqual([]);
    });

    it("SATELLITEからSPLITに切り替えた場合も、SPLIT Onを送信し、現在のRxを通知し、Txを再送信すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      const res = await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SPLIT));

      expect(res).toBe(true);
      expect(ctx.sentHex()).toEqual([SPLIT_ON, GET_TX_STATUS, GET_FREQ_MODE]);
      expect(ctx.freqData()).toEqual([{ downlinkHz: 145800000, downlinkMode: "" }]);
      ctx.clear();
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_TX_STATUS, GET_FREQ_MODE, ...txOps(freqCmd(145900000))]);
    });

    it("シリアル未接続の場合は、falseを返し、未接続メッセージを通知すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.serial().simulateDisconnect();

      const res = await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SATELLITE));

      expect(res).toBe(false);
      expect(vi.mocked(fireIpcEvent)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(fireIpcEvent).mock.calls[0][0]).toBe("onNoticeMessage");
    });
  });

  describe("Txの設定（サテライトモードOn）", () => {
    it("Txの周波数・運用モードは、Tx VFOへ切り替えて設定し、Rx VFOへ戻すこと", async () => {
      await startSatelliteMode();

      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM });
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([
        // 書き込みの前に、表示中のVFOを確認する（定期読み取りを兼ねる）
        GET_FREQ_MODE,
        ...txOps("0800000007"),
        ...txOps(freqCmd(145900000)),
      ]);
      expect(ctx.sim.vfos[1].freqHz).toBe(145900000);
      // 処理後は、Rx VFOが表示されている
      expect(ctx.sim.displayed).toBe(0);
    });

    it("FMの場合、前回送信した周波数との差が500Hz未満の更新は、送信しないこと（Tx VFOの切り替えの頻度を抑える）", async () => {
      await startSatelliteMode();
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM });
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.controller.setFreq({ uplinkHz: 145900499, uplinkMode: "" });
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);
    });

    it("FMの場合、前回送信した周波数との差が500Hz以上の更新は、送信すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM });
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.controller.setFreq({ uplinkHz: 145900500, uplinkMode: "" });
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, ...txOps(freqCmd(145900500))]);
    });

    it("SSBの場合は、50Hz未満の更新は送信せず、50Hz以上の更新は送信すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.USB });
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.controller.setFreq({ uplinkHz: 145900049, uplinkMode: "" });
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);
      ctx.clear();

      await ctx.controller.setFreq({ uplinkHz: 145900050, uplinkMode: "" });
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, ...txOps(freqCmd(145900050))]);
    });

    it("送信間引きで送信しなかった値との差は、次の更新で、前回送信した値からの差として判定すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM });
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();

      // 400Hz、450Hzと少しずつ変化しても、前回送信した値（145.900.000）からの差が500Hz以上になるまでは送信しない
      await ctx.controller.setFreq({ uplinkHz: 145900400, uplinkMode: "" });
      await ctx.cycle();
      await ctx.controller.setFreq({ uplinkHz: 145900450, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.controller.setFreq({ uplinkHz: 145900550, uplinkMode: "" });
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, ...txOps(freqCmd(145900550))]);
    });

    it("Txの運用モードを変更した場合は、周波数の差が閾値未満でも、周波数も送信すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM });
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.USB });
      await ctx.controller.setFreq({ uplinkHz: 145900100, uplinkMode: "" });
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, ...txOps("0100000007"), ...txOps(freqCmd(145900100))]);
    });

    it("強制設定（isForce）の場合は、差が閾値未満でも送信すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.FM });
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();

      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" }, true);
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, ...txOps(freqCmd(145900000))]);
    });

    it("送信中は、Tx VFOの設定を行わず、要求を保持して、受信に戻った次の周期に送信すること", async () => {
      await startSatelliteMode();
      await ctx.controller.setFreq({ uplinkHz: 145900000, uplinkMode: "" });
      ctx.sim.isTransmitting = true;

      await ctx.cycle();
      // VFOは切り替えず、送信ステータスの確認のみ（表示中のVFOの読み取りの後）
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, GET_TX_STATUS]);
      ctx.clear();

      ctx.sim.isTransmitting = false;
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, ...txOps(freqCmd(145900000))]);
    });
  });

  describe("無線機側の操作の検知（ポーリング）", () => {
    it("同一バンド内で周波数が変更された場合は、アップリンクとして通知し、ドップラーシフトの待機を通知すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();
      ctx.sim.vfos[0].freqHz = 145810000;

      await ctx.cycle();

      expect(ctx.freqData()).toEqual([{ uplinkHz: 145810000, uplinkMode: "" }]);
      expect(ctx.waitCb.mock.calls.map(([res]) => res.data)).toEqual([true]);
    });

    it("サテライトモードOnでは、ダウンリンクとして通知すること", async () => {
      await startSatelliteMode();
      ctx.sim.vfos[0].freqHz = 145810000;

      await ctx.cycle();

      expect(ctx.freqData()).toEqual([{ downlinkHz: 145810000, downlinkMode: "" }]);
    });

    it("運用モードが変更された場合は、通知する（ドップラーシフトの待機は通知しない）こと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();
      ctx.sim.vfos[0].mode = 0x01;

      await ctx.cycle();

      expect(ctx.modeData()).toEqual([{ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.USB }]);
      expect(ctx.waitCb).not.toHaveBeenCalled();
    });

    it("変更を検知した後は、一時停止の間、RSTからの送信を行わず（読み取りのみ）、一時停止の解除後に送信すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.sim.vfos[0].freqHz = 145810000;
      await ctx.cycle();
      ctx.clear();

      await ctx.controller.setFreq({ downlinkHz: 145900000, downlinkMode: "" });
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);

      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
      ctx.clear();
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([freqCmd(145900000)]);
    });

    it("一時停止中に、さらに変更を検知した場合は、一時停止の時間が延長されること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.sim.vfos[0].freqHz = 145810000;
      await ctx.cycle();

      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_WAIT_MS - 500);
      ctx.sim.vfos[0].freqHz = 145820000;
      await ctx.cycle();
      await ctx.controller.setFreq({ downlinkHz: 145900000, downlinkMode: "" });
      ctx.clear();

      // 最初の検知からはTRANSCEIVE_WAIT_MSを過ぎているが、2回目の検知から数えると、一時停止中
      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_WAIT_MS - 500);
      await ctx.cycle();
      expect(ctx.sentHex().some((hex) => hex === freqCmd(145900000))).toBe(false);
    });

    it("前回の値からアマチュアバンドをまたぐ変化は、VFOが切り替えられたとみなし、通知せず、警告ログを出力すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();
      // VFO-A（145.8MHz）からVFO-B（435MHz）に切り替えられた
      ctx.sim.displayed = 1;

      await ctx.cycle();

      expect(ctx.freqCb).not.toHaveBeenCalled();
      expect(ctx.waitCb).not.toHaveBeenCalled();
      expect(mockWarn).toHaveBeenCalledTimes(1);
    });

    it("VFOが元に戻された場合は、次の読み取りで、通常の処理に復帰すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.sim.displayed = 1;
      await ctx.cycle();
      ctx.clear();
      mockWarn.mockClear();

      ctx.sim.displayed = 0;
      ctx.sim.vfos[0].freqHz = 145810000;
      await ctx.cycle();

      expect(mockWarn).not.toHaveBeenCalled();
      expect(ctx.freqData()).toEqual([{ uplinkHz: 145810000, uplinkMode: "" }]);
    });

    it("RSTから周波数の設定要求がある場合は、無線機から読み取った周波数を、反映しないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      // 送信の一時停止中に要求を出し、要求が保持されたまま読み取りが行われる状態にする
      ctx.sim.vfos[0].freqHz = 145810000;
      await ctx.cycle();
      await ctx.controller.setFreq({ downlinkHz: 145900000, downlinkMode: "" });
      ctx.clear();
      ctx.sim.vfos[0].freqHz = 145820000;

      await ctx.cycle();

      expect(ctx.freqCb).not.toHaveBeenCalled();
    });

    it("DIGを受信した場合、RSTが直前に要求したLSB-Dを維持し、通知しないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      await ctx.controller.setMode({ downlinkHz: null, downlinkMode: Constant.Transceiver.OpeMode.LSB_D });
      await ctx.cycle();
      await vi.advanceTimersByTimeAsync(1000);
      ctx.clear();

      await ctx.cycle();

      // DIG（0x0a）に設定されており、RSTの要求（LSB-D）を維持する
      expect(ctx.sim.current.mode).toBe(0x0a);
      expect(ctx.modeCb).not.toHaveBeenCalled();
    });
  });

  describe("VFOずれの検知中の書き込み停止（サテライトモードOn）", () => {
    /** 通知（トースト）の種別の一覧 */
    const notices = () =>
      vi.mocked(fireIpcEvent).mock.calls.map(([, message]) => (message as { type: string } | undefined)?.type);

    /**
     * Rx=437.8MHz（VFO-A）、Tx=145.99MHz（VFO-B）を設定した状態にする
     */
    async function startWithRxTx() {
      await startSatelliteMode();
      await ctx.controller.setFreq({ downlinkHz: 437800000, downlinkMode: "" });
      await ctx.controller.setFreq({ uplinkHz: 145990000, uplinkMode: "" });
      await ctx.cycle();
      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437800000, 145990000]);
      ctx.clear();
      mockWarn.mockClear();
      vi.mocked(fireIpcEvent).mockClear();
    }

    it("無線機側でTx VFOに切り替えられた場合は、Rx・Txの要求が毎周期あっても書き込まず、1回だけ通知すること", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;

      for (let i = 1; i <= 3; i++) {
        await ctx.controller.setFreq({ downlinkHz: 437800000 + i * 1000, downlinkMode: "" });
        await ctx.controller.setFreq({ uplinkHz: 145990000 - i * 1000, uplinkMode: "" });
        await ctx.cycle();
      }

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, GET_TX_STATUS, GET_FREQ_MODE, GET_FREQ_MODE, GET_FREQ_MODE]);
      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437800000, 145990000]);
      expect(notices()).toEqual([Constant.GlobalEvent.NOTICE_ERR]);
      expect(mockWarn).toHaveBeenCalledTimes(1);
      expect(ctx.freqCb).not.toHaveBeenCalled();
    });

    it("VFOが元に戻された場合は、通知し、最新のRx・Txを正しいVFOに書き込むこと", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;
      await ctx.controller.setFreq({ downlinkHz: 437801000, downlinkMode: "" });
      await ctx.controller.setFreq({ uplinkHz: 145989000, uplinkMode: "" });
      await ctx.cycle();
      await ctx.controller.setFreq({ uplinkHz: 145985000, uplinkMode: "" });
      await ctx.cycle();

      ctx.sim.displayed = 0;
      await ctx.cycle();

      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437801000, 145985000]);
      expect(ctx.sim.displayed).toBe(0);
      expect(notices()).toEqual([Constant.GlobalEvent.NOTICE_ERR, Constant.GlobalEvent.NOTICE_INFO]);
    });

    it("要求がなくても、検知中に無線機側で変更されたTxの周波数は、復帰時に設定し直すこと", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;
      await ctx.cycle();
      ctx.sim.vfos[1].freqHz = 145900000;

      ctx.sim.displayed = 0;
      await ctx.cycle();

      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437800000, 145990000]);
    });

    it("検知中に、無線機側でTxがアマチュアバンドの範囲外に変更されても、復帰とみなさず、書き込まないこと", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;
      await ctx.cycle();
      ctx.clear();
      vi.mocked(fireIpcEvent).mockClear();

      // 146MHzを超えると、バンドの判定は範囲外になる
      for (const freqHz of [146005000, 146015000]) {
        ctx.sim.vfos[1].freqHz = freqHz;
        await ctx.controller.setFreq({ downlinkHz: 437820000, downlinkMode: "" });
        await ctx.controller.setFreq({ uplinkHz: 145980000, uplinkMode: "" });
        await ctx.cycle();
      }

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, GET_FREQ_MODE]);
      expect(notices()).toEqual([]);
      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437800000, 146015000]);

      // Rx VFOに戻すと、最新のRx・Txが、それぞれ正しいVFOに書き込まれること
      ctx.sim.displayed = 0;
      await ctx.cycle();
      expect(notices()).toEqual([Constant.GlobalEvent.NOTICE_INFO]);
      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437820000, 145980000]);
      expect(ctx.sim.displayed).toBe(0);
    });

    it("送信中にTx VFOの周波数が読み取れた場合は、書き込みを見送り、通知しないこと。受信に戻ると書き込むこと", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;
      ctx.sim.isTransmitting = true;
      await ctx.controller.setFreq({ downlinkHz: 437801000, downlinkMode: "" });
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, GET_TX_STATUS]);

      ctx.sim.displayed = 0;
      ctx.sim.isTransmitting = false;
      await ctx.cycle();

      expect(ctx.sim.vfos[0].freqHz).toBe(437801000);
      expect(notices()).toEqual([]);
    });

    it("読み取りの直後に受信へ戻った場合（再確認でRx VFOに戻っている場合）は、VFOずれとしないこと", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;
      const original = ctx.sim.respond;
      FakeSerialComm.responder = (sent) => {
        const res = original(sent);
        // 送信ステータスの応答と同時に、Rx VFOの表示に戻る
        if (Buffer.from(sent).toString("hex") === GET_TX_STATUS) {
          ctx.sim.displayed = 0;
        }
        return res;
      };

      await ctx.cycle();

      expect(notices()).toEqual([]);
    });

    it("周波数を読み取れない場合は、書き込みを見送り、読み取れるようになった周期に書き込むこと", async () => {
      await startWithRxTx();
      ctx.sim.muted = true;
      await ctx.controller.setFreq({ downlinkHz: 437801000, downlinkMode: "" });
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);

      ctx.sim.muted = false;
      await ctx.cycle();

      expect(ctx.sim.vfos[0].freqHz).toBe(437801000);
      expect(notices()).toEqual([]);
    });

    it("RxとTxのバンドが逆の衛星へ切り替えた場合は、VFOずれと誤判定せず、書き込むこと", async () => {
      await startWithRxTx();

      await ctx.controller.setFreq({ downlinkHz: 145900000, downlinkMode: "" });
      await ctx.controller.setFreq({ uplinkHz: 435100000, uplinkMode: "" });
      await ctx.cycle();
      await ctx.cycle();

      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([145900000, 435100000]);
      expect(notices()).toEqual([]);
    });

    it("検知中にAutoOnした場合は、書き込まずに保持し、復帰後に、周波数・運用モード・トーンを設定すること", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;

      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "FM", "USB", 88.5));
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, GET_TX_STATUS, GET_FREQ_MODE]);

      ctx.sim.displayed = 0;
      await ctx.cycle();

      expect(ctx.sim.vfos).toEqual([
        { freqHz: 435100000, mode: 0x01 },
        { freqHz: 145900000, mode: 0x08 },
      ]);
      expect(ctx.sim.toneMode).toBe("4a");
      expect(ctx.sim.toneFreq).toBe("08850885");
      ctx.clear();

      // 設定済みのトーンは、再送しない
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE]);
    });

    it("送信中にAutoOffした場合は、受信に戻った後に、トーンをOffにすること", async () => {
      await startWithRxTx();
      ctx.sim.isTransmitting = true;
      await ctx.run(ctx.controller.autoOff());
      expect(ctx.sim.toneMode).toBe("");

      ctx.sim.isTransmitting = false;
      await ctx.cycle();

      expect(ctx.sim.toneMode).toBe("8a");
    });

    it("サテライトモードOffにすると、検知状態を解除し、書き込みの前の確認も行わないこと", async () => {
      await startWithRxTx();
      ctx.sim.displayed = 1;
      await ctx.cycle();
      await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.UNSET));
      ctx.clear();

      await ctx.controller.setFreq({ downlinkHz: 145800000, downlinkMode: "" });
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([freqCmd(145800000)]);
    });
  });

  describe("SPLIT（RxとTxが同じバンド）", () => {
    // Rx、Txの周波数
    const RX_HZ = 145800000;
    const TX_HZ = 145990000;

    /**
     * 開始してSPLITにし、Txを設定して、送信履歴等をクリアする
     */
    async function startSplit() {
      ctx = createFt897Context();
      await ctx.start();
      await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SPLIT));
      await ctx.controller.setFreq({ uplinkHz: TX_HZ, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();
      vi.mocked(fireIpcEvent).mockClear();
    }

    it("SPLIT Onを送信し、現在の周波数・モードを、ダウンリンクとして通知すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();

      const res = await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.SPLIT));

      expect(res).toBe(true);
      expect(ctx.sentHex()).toEqual([SPLIT_ON, GET_TX_STATUS, GET_FREQ_MODE]);
      expect(ctx.freqData()).toEqual([{ downlinkHz: RX_HZ, downlinkMode: "" }]);
      expect(ctx.modeData()).toEqual([{ downlinkHz: null, downlinkMode: Constant.Transceiver.OpeMode.FM }]);
      expect(ctx.sim.isSplit).toBe(true);
    });

    it("Rx・Txの要求を、それぞれのVFOに設定すること", async () => {
      await startSplit();

      await ctx.controller.setFreq({ downlinkHz: 145825000, downlinkMode: "" });
      await ctx.controller.setFreq({ uplinkHz: 145980000, uplinkMode: "" });
      await ctx.cycle();

      expect(ctx.sim.vfos[0].freqHz).toBe(145825000);
      expect(ctx.sim.vfos[1].freqHz).toBe(145980000);
      expect(ctx.sim.displayed).toBe(0);
    });

    it("Offにすると、SPLIT Offを送信すること", async () => {
      await startSplit();

      await ctx.run(ctx.controller.setSatelliteMode(Constant.Transceiver.SatelliteMode.UNSET));

      expect(ctx.sentHex()).toEqual([SPLIT_OFF, GET_FREQ_MODE]);
      expect(ctx.sim.isSplit).toBe(false);
    });

    it("無線機側でTx VFOに切り替えられた場合は、書き込みを停止して1回だけ通知し、戻された後に再開すること", async () => {
      await startSplit();
      ctx.sim.displayed = 1;

      for (let i = 1; i <= 3; i++) {
        await ctx.controller.setFreq({ downlinkHz: RX_HZ + i * 100, downlinkMode: "" });
        await ctx.controller.setFreq({ uplinkHz: TX_HZ + i * 1000, uplinkMode: "" });
        await ctx.cycle();
      }
      expect(ctx.sim.vfos[0].freqHz).toBe(RX_HZ);
      expect(ctx.sim.vfos[1].freqHz).toBe(TX_HZ);
      expect(ctx.freqCb).not.toHaveBeenCalled();
      expect(vi.mocked(fireIpcEvent)).toHaveBeenCalledTimes(1);

      ctx.sim.displayed = 0;
      await ctx.cycle();
      expect(ctx.sim.vfos[0].freqHz).toBe(RX_HZ + 300);
      expect(ctx.sim.vfos[1].freqHz).toBe(TX_HZ + 3000);
      expect(vi.mocked(fireIpcEvent)).toHaveBeenCalledTimes(2);
    });

    it("Tx周波数に10Hz未満の端数がある場合も、Tx VFOへの切り替えを検知すること", async () => {
      await startSplit();
      await ctx.controller.setFreq({ uplinkHz: 145981234, uplinkMode: "" });
      await ctx.cycle();
      ctx.clear();
      ctx.sim.displayed = 1;

      await ctx.cycle();

      expect(ctx.freqCb).not.toHaveBeenCalled();
      expect(vi.mocked(fireIpcEvent)).toHaveBeenCalledTimes(1);
    });

    it("検知中にTx VFOのダイヤルが回されても、復帰とみなさず、書き込まないこと", async () => {
      await startSplit();
      ctx.sim.displayed = 1;
      await ctx.cycle();
      ctx.sim.vfos[1].freqHz = 145985000;

      await ctx.controller.setFreq({ downlinkHz: 145825000, downlinkMode: "" });
      await ctx.cycle();

      expect(ctx.sim.vfos[1].freqHz).toBe(145985000);
      expect(ctx.freqCb).not.toHaveBeenCalled();
    });

    it("Rx VFOのダイヤル操作は、VFOずれとせず、ダウンリンクとして通知すること", async () => {
      await startSplit();
      ctx.sim.vfos[0].freqHz = 145810000;

      await ctx.cycle();

      expect(ctx.freqData()).toEqual([{ downlinkHz: 145810000, downlinkMode: "" }]);
      expect(vi.mocked(fireIpcEvent)).not.toHaveBeenCalled();
    });

    it("送信中は、周波数の読み取りも書き込みも行わず、受信に戻った周期に、要求を送信すること", async () => {
      await startSplit();
      // 送信中は、Tx VFOの周波数が読み取れる
      ctx.sim.isTransmitting = true;
      ctx.sim.displayed = 1;
      await ctx.controller.setFreq({ downlinkHz: 145825000, downlinkMode: "" });
      await ctx.cycle();
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_TX_STATUS, GET_TX_STATUS]);
      expect(ctx.freqCb).not.toHaveBeenCalled();
      expect(vi.mocked(fireIpcEvent)).not.toHaveBeenCalled();

      ctx.sim.isTransmitting = false;
      ctx.sim.displayed = 0;
      await ctx.cycle();
      expect(ctx.sim.vfos[0].freqHz).toBe(145825000);
    });

    it("AutoOn：Rx・Txの周波数・運用モードとトーンを設定すること", async () => {
      await startSplit();

      await ctx.run(
        ctx.controller.initAutoOn(
          145980000,
          145825000,
          Constant.Transceiver.OpeMode.FM,
          Constant.Transceiver.OpeMode.FM,
          67
        )
      );

      expect(ctx.sim.vfos[0].freqHz).toBe(145825000);
      expect(ctx.sim.vfos[1].freqHz).toBe(145980000);
      expect(ctx.sim.toneFreq.startsWith("0670")).toBe(true);
      expect(ctx.sim.displayed).toBe(0);
    });

    it("AutoOff：送信中の場合は、受信に戻った後に、トーンをOffにすること", async () => {
      await startSplit();
      await ctx.run(
        ctx.controller.initAutoOn(
          145980000,
          145825000,
          Constant.Transceiver.OpeMode.FM,
          Constant.Transceiver.OpeMode.FM,
          67
        )
      );
      const toneMode = ctx.sim.toneMode;
      ctx.sim.isTransmitting = true;
      await ctx.run(ctx.controller.autoOff());
      expect(ctx.sim.toneMode).toBe(toneMode);

      ctx.sim.isTransmitting = false;
      await ctx.cycle();
      expect(ctx.sim.toneMode).toBe("8a");
    });
  });

  describe("続けて行われた無線機側の操作の検知（サテライトモードOn）", () => {
    const { USB, CW, FM } = Constant.Transceiver.OpeMode;

    /**
     * Rx=437.8MHz（USB）、Tx=145.99MHzを設定し、画面側の動作（受信した値を画面に反映し、設定要求として折り返す）を再現する
     */
    async function startWithEcho() {
      await startSatelliteMode();
      await ctx.controller.setMode({ downlinkHz: null, downlinkMode: USB });
      await ctx.controller.setFreq({ downlinkHz: 437800000, downlinkMode: "" });
      await ctx.controller.setFreq({ uplinkHz: 145990000, uplinkMode: "" });
      await ctx.cycle();
      ctx.freqCb.mockImplementation((res) => {
        if (res.data && "downlinkHz" in res.data) {
          void ctx.controller.setFreq({ downlinkHz: res.data.downlinkHz, downlinkMode: "" });
        }
      });
      ctx.modeCb.mockImplementation((res) => {
        if (res.data && "downlinkMode" in res.data) {
          void ctx.controller.setMode({ downlinkHz: null, downlinkMode: res.data.downlinkMode });
        }
      });
      ctx.clear();
    }

    /** 書き込みのコマンド（読み取り、送信状態の確認以外） */
    const writes = () => ctx.sentHex().filter((hex) => hex !== GET_FREQ_MODE && hex !== GET_TX_STATUS);

    it("ダイヤルを続けて回した場合は、一時停止中の変更も通知し、停止の解除後も、古い値を書き込まないこと", async () => {
      await startWithEcho();

      for (const freqHz of [437800210, 437800350, 437800540]) {
        ctx.sim.vfos[0].freqHz = freqHz;
        await ctx.cycle();
      }
      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
      await ctx.cycle();

      expect(ctx.freqData().map((data) => (data as { downlinkHz: number }).downlinkHz)).toEqual([
        437800210, 437800350, 437800540,
      ]);
      expect(writes()).toEqual([]);
      expect(ctx.sim.vfos[0].freqHz).toBe(437800540);
    });

    it("運用モードを続けて切り替えた場合も、一時停止中の変更を通知し、古いモードを書き込まないこと", async () => {
      await startWithEcho();

      ctx.sim.vfos[0].mode = 0x02;
      await ctx.cycle();
      ctx.sim.vfos[0].mode = 0x08;
      await ctx.cycle();
      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_MODE_WAIT_MS);
      await ctx.cycle();

      expect(ctx.modeData().map((data) => (data as { downlinkMode: string }).downlinkMode)).toEqual([CW, FM]);
      expect(writes()).toEqual([]);
      expect(ctx.sim.vfos[0].mode).toBe(0x08);
    });

    it("毎周期Rxの要求がある場合（ドップラーシフト補正中）も、書き込みの前に操作を検知し、上書きしないこと", async () => {
      await startWithEcho();
      await ctx.controller.setFreq({ downlinkHz: 437800010, downlinkMode: "" });
      await ctx.cycle();
      expect(writes()).toEqual([freqCmd(437800010)]);
      ctx.clear();

      ctx.sim.vfos[0].freqHz = 437803000;
      await ctx.controller.setFreq({ downlinkHz: 437800020, downlinkMode: "" });
      await ctx.controller.setFreq({ uplinkHz: 145980000, uplinkMode: "" });
      await ctx.cycle();

      expect(ctx.freqData()).toEqual([{ downlinkHz: 437803000, downlinkMode: "" }]);
      expect(ctx.waitCb).toHaveBeenCalledTimes(1);
      expect(writes()).toEqual([]);

      // 補正の再開後は、新しい要求を送信すること
      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
      await ctx.controller.setFreq({ downlinkHz: 437803010, downlinkMode: "" });
      await ctx.cycle();
      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437803010, 145980000]);
    });

    it("毎周期Rxの要求がある場合も、運用モードの操作を検知すること", async () => {
      await startWithEcho();
      ctx.sim.vfos[0].mode = 0x02;
      await ctx.controller.setFreq({ downlinkHz: 437800010, downlinkMode: "" });

      await ctx.cycle();

      expect(ctx.modeData()).toEqual([{ downlinkHz: null, downlinkMode: CW }]);
      expect(writes()).toEqual([]);
    });

    it("一時停止中に画面で周波数が変更され、無線機側の操作がない場合は、停止の解除後に、画面の値を書き込むこと", async () => {
      await startWithEcho();
      ctx.sim.vfos[0].freqHz = 437801000;
      await ctx.cycle();

      await ctx.controller.setFreq({ downlinkHz: 437850000, downlinkMode: "" });
      await ctx.cycle();
      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
      await ctx.cycle();

      expect(ctx.sim.vfos[0].freqHz).toBe(437850000);
    });

    it("一時停止中に画面で周波数が変更された後、さらにダイヤルが回された場合は、後から行われた無線機側の操作を優先すること", async () => {
      await startWithEcho();
      ctx.sim.vfos[0].freqHz = 437801000;
      await ctx.cycle();
      await ctx.controller.setFreq({ downlinkHz: 437850000, downlinkMode: "" });

      ctx.sim.vfos[0].freqHz = 437802000;
      await ctx.cycle();
      await vi.advanceTimersByTimeAsync(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
      await ctx.cycle();

      expect(ctx.sim.vfos[0].freqHz).toBe(437802000);
      expect(ctx.freqData().at(-1)).toEqual({ downlinkHz: 437802000, downlinkMode: "" });
    });

    it("AutoOnの設定が書き込まれずに残っている場合は、無線機側の操作があっても、AutoOnの設定を優先すること", async () => {
      await startWithEcho();
      // Tx VFOが表示された状態でAutoOnし、設定を保留させる
      ctx.sim.displayed = 1;
      await ctx.cycle();
      await ctx.run(ctx.controller.initAutoOn(145970000, 437700000, USB, USB, null));
      expect(ctx.sim.vfos[0].freqHz).toBe(437800000);

      // Rx VFOに戻した直後に、ダイヤルが回された
      ctx.sim.displayed = 0;
      ctx.sim.vfos[0].freqHz = 437801000;
      await ctx.cycle();

      expect(ctx.sim.vfos.map((v) => v.freqHz)).toEqual([437700000, 145970000]);
    });
  });

  describe("initAutoOn / autoOff", () => {
    it("サテライトモードOff：Rxの周波数・運用モードのみを設定すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();

      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "FM", "USB", 88.5));

      expect(ctx.sentHex()).toEqual(["0100000007", freqCmd(435100000)]);
    });

    it("サテライトモードOn：Rx→Txの順に、運用モード・周波数を設定し、FMの場合はトーンを設定すること（Txの周波数は閾値によらず送信）", async () => {
      await startSatelliteMode();

      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "FM", "USB", 88.5));

      expect(ctx.sentHex()).toEqual([
        // 表示中のVFOの確認
        GET_FREQ_MODE,
        // Rx
        "0100000007",
        freqCmd(435100000),
        // Tx
        ...txOps("0800000007"),
        ...txOps(freqCmd(145900000)),
        // トーン（CTCSS ENC On、88.5Hz）
        ...txOps("4a0000000a", "088508850b"),
      ]);
      expect(ctx.sim.toneMode).toBe("4a");
      expect(ctx.sim.toneFreq).toBe("08850885");
    });

    it("DIG以外のモードから、DIG（USB-D、LSB-D）でAutoOnした場合も、Rx・Txが指定の周波数になり、無線機側の操作と誤認しないこと", async () => {
      await startSatelliteMode();
      const { USB_D, LSB_D } = Constant.Transceiver.OpeMode;

      await ctx.run(ctx.controller.initAutoOn(145990000, 437800000, LSB_D, USB_D, null));

      expect(ctx.sim.vfos).toEqual([
        { freqHz: 437800000, mode: 0x0a },
        { freqHz: 145990000, mode: 0x0a },
      ]);
      ctx.clear();
      await ctx.cycle();
      expect(ctx.freqCb).not.toHaveBeenCalled();
      expect(ctx.waitCb).not.toHaveBeenCalled();
    });

    it("AutoOnの後に、RSTで運用モードのみを変更した場合は、Rx・Txの周波数を設定し直すこと", async () => {
      await startSatelliteMode();
      const { USB_D, LSB_D, USB, LSB } = Constant.Transceiver.OpeMode;
      await ctx.run(ctx.controller.initAutoOn(145990000, 437800000, LSB_D, USB_D, null));

      await ctx.controller.setMode({ downlinkHz: null, downlinkMode: USB });
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: LSB });
      await ctx.cycle();

      expect(ctx.sim.vfos).toEqual([
        { freqHz: 437800000, mode: 0x01 },
        { freqHz: 145990000, mode: 0x00 },
      ]);
    });

    it("Txの運用モードを設定できなかった場合（送信中）は、周波数も設定せず、受信に戻った後に、両方を設定すること", async () => {
      await startSatelliteMode();
      ctx.sim.isTransmitting = true;
      await ctx.controller.setMode({ uplinkHz: null, uplinkMode: Constant.Transceiver.OpeMode.LSB_D });
      await ctx.controller.setFreq({ uplinkHz: 145990000, uplinkMode: "" });
      await ctx.cycle();
      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, GET_TX_STATUS]);

      ctx.sim.isTransmitting = false;
      await ctx.cycle();

      expect(ctx.sim.vfos[1]).toEqual({ freqHz: 145990000, mode: 0x0a });
    });

    it("サテライトモードOn：TxがFM系以外の場合は、トーン周波数があっても、トーンをOffにすること", async () => {
      await startSatelliteMode();

      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "USB", "USB", 88.5));

      const sent = ctx.sentHex();
      expect(sent.slice(-4)).toEqual(txOps("8a0000000a"));
      expect(sent.some((hex) => hex.endsWith("0b"))).toBe(false);
    });

    it("サテライトモードOn：TxがFMでトーン周波数がない場合は、トーンをOffにすること", async () => {
      await startSatelliteMode();

      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "FM", "FM", null));

      expect(ctx.sentHex().slice(-4)).toEqual(txOps("8a0000000a"));
    });

    it("同じ値で2回AutoOnした場合も、Txの周波数を送信すること（強制送信）", async () => {
      await startSatelliteMode();
      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "FM", "FM", null));
      ctx.clear();

      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "FM", "FM", null));

      expect(ctx.sentHex()).toContain(freqCmd(145900000));
      expect(ctx.sentHex()).toContain(freqCmd(435100000));
    });

    it("autoOff：Tx VFOへ切り替えて、トーンをOffにすること", async () => {
      await startSatelliteMode();

      await ctx.run(ctx.controller.autoOff());

      expect(ctx.sentHex()).toEqual([GET_FREQ_MODE, ...txOps("8a0000000a")]);
    });

    it("シリアル未接続の場合は、何もしないこと", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.serial().simulateDisconnect();
      ctx.clear();

      await ctx.run(ctx.controller.initAutoOn(145900000, 435100000, "FM", "FM", 88.5));
      await ctx.run(ctx.controller.autoOff());

      expect(ctx.sentHex()).toEqual([]);
    });
  });

  describe("接続の異常", () => {
    it("起動から2秒間、無線機から一度も応答がない場合は、定期処理を停止し、シリアルを切断して、受信タイムアウトを通知すること", async () => {
      ctx = createFt897Context();
      ctx.sim.muted = true;
      await ctx.start();
      ctx.clear();

      await vi.advanceTimersByTimeAsync(2500);
      await ctx.cycle();

      expect(ctx.serial().isOpen()).toBe(false);
      expect(ctx.freqCb).toHaveBeenCalledTimes(1);
      expect(ctx.freqCb.mock.calls[0][0].status).toBe(false);
      expect(ctx.modeCb).toHaveBeenCalledTimes(1);
      expect(ctx.modeCb.mock.calls[0][0].status).toBe(false);
    });

    it("起動から2秒が経過する前は、応答がなくても、タイムアウトとしないこと", async () => {
      ctx = createFt897Context();
      ctx.sim.muted = true;
      await ctx.start();
      ctx.clear();

      await ctx.cycle();

      expect(ctx.serial().isOpen()).toBe(true);
      expect(ctx.freqCb).not.toHaveBeenCalled();
    });

    it("シリアルが切断された場合は、未接続メッセージを通知し、定期処理を停止すること", async () => {
      ctx = createFt897Context();
      await ctx.start();
      ctx.clear();
      vi.mocked(fireIpcEvent).mockClear();

      ctx.serial().simulateDisconnect();
      await ctx.cycle();
      await ctx.cycle();

      expect(ctx.sentHex()).toEqual([]);
      expect(vi.mocked(fireIpcEvent)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(fireIpcEvent).mock.calls[0][0]).toBe("onNoticeMessage");
    });
  });
});
