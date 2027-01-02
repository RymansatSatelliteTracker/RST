import Constant from "@/common/Constant.js";
import I18nMsgs from "@/common/I18nMsgs.js";
import { AppConfigModel } from "@/common/model/AppConfigModel.js";
import type { DownlinkType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import { ApiResponse } from "@/common/types/types.js";
import ApiAppConfig from "@/renderer/api/ApiAppConfig.js";
import ApiTransceiver from "@/renderer/api/ApiTransceiver.js";
import AutoTrackingHelper from "@/renderer/common/util/AutoTrackingHelper.js";
import I18nUtil from "@/renderer/common/util/I18nUtil.js";
import useTransceiverCtrl from "@/renderer/components/organisms/TransceiverCtrl/useTransceiverCtrl.js";
import ActiveSatServiceHub from "@/renderer/service/ActiveSatServiceHub.js";
import FrequencyTrackService from "@/renderer/service/FrequencyTrackService.js";
import { useStoreAutoState } from "@/renderer/store/useStoreAutoState.js";
import AppRendererLogger from "@/renderer/util/AppRendererLogger.js";
import emitter from "@/renderer/util/EventBus.js";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, nextTick, ref, type App } from "vue";

const { UNSET, SATELLITE, SPLIT } = Constant.Transceiver.SatelliteMode;
const { FIXED_SAT, FIXED_RX, FIXED_TX } = Constant.Transceiver.DopplerShiftMode;

/** 衛星設定の下り/上り周波数（同一バンド） */
const RX_HZ = 145800000;
const TX_HZ = 145990000;
/** ドップラーファクター（衛星が接近中：下りは高く、上りは低く補正する） */
const RX_FACTOR = 1.00001;
const TX_FACTOR = 0.99999;

/**
 * SPLITに関する、画面と無線機の連携のテスト
 */
describe("useTransceiverCtrl（SPLIT）", () => {
  let app: App | null = null;
  let isReady = true;
  let setting: ReturnType<ActiveSatServiceHub["getActiveSatTransceiverSetting"]>;
  // メイン側からの通知を模擬するためのコールバック
  let onRecvFreq: (res: ApiResponse<UplinkType | DownlinkType>) => void | Promise<void>;
  let onRecvMode: (res: ApiResponse<UplinkType | DownlinkType>) => void;
  let onDopplerWait: (res: ApiResponse<boolean>) => void;
  let onChangeSat: () => void | Promise<void>;

  const setFreqSpy = vi.spyOn(ApiTransceiver, "setTransceiverFrequency");
  const setModeSpy = vi.spyOn(ApiTransceiver, "setTransceiverMode");
  const setSatelliteModeSpy = vi.spyOn(ApiTransceiver, "setSatelliteMode");
  const initAutoOnSpy = vi.spyOn(ApiTransceiver, "transceiverInitAutoOn");
  const autoOffSpy = vi.spyOn(ApiTransceiver, "transceiverAutoOff");
  const emitSpy = vi.spyOn(emitter, "emit");

  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());

    isReady = true;
    setting = {
      downlink: { downlinkHz: RX_HZ, downlinkMode: "FM" },
      uplink: { uplinkHz: TX_HZ, uplinkMode: "FM-D" },
      beacon: null,
      satelliteMode: false,
      splitMode: true,
      satTrackMode: null,
      dopplerShiftMode: FIXED_SAT,
      toneHz: null,
    };

    const appConfig = new AppConfigModel();
    Object.assign(appConfig.transceiver, {
      port: "COM3",
      transceiverId: "IC-9700",
      baudrateBps: "9600",
      autoTrackingIntervalSec: "1",
      dopplerResumeDelaySec: "2",
      rxFrequency: "0145.800.000",
      txFrequency: "0145.800.000",
    });
    vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
    vi.spyOn(AutoTrackingHelper, "isTransceiverTrackingTimeRange").mockResolvedValue(true);
    vi.spyOn(I18nUtil, "getMsg").mockImplementation((msg) => msg?.ja ?? "");
    vi.spyOn(AppRendererLogger, "debug").mockImplementation(() => {});
    vi.spyOn(AppRendererLogger, "info").mockImplementation(() => {});
    emitSpy.mockImplementation(() => {});

    vi.spyOn(ApiTransceiver, "isReady").mockImplementation(() => Promise.resolve(new ApiResponse(isReady)));
    setFreqSpy.mockResolvedValue(undefined);
    setModeSpy.mockResolvedValue(undefined);
    setSatelliteModeSpy.mockResolvedValue(true);
    initAutoOnSpy.mockResolvedValue(undefined);
    autoOffSpy.mockResolvedValue(undefined);
    vi.spyOn(ApiTransceiver, "dopplerShiftWaitingCallback").mockImplementation((cb) => {
      onDopplerWait = cb;
    });
    vi.spyOn(ApiTransceiver, "onChangeTransceiverFrequency").mockImplementation((cb) => {
      onRecvFreq = cb;
    });
    vi.spyOn(ApiTransceiver, "onChangeTransceiverMode").mockImplementation((cb) => {
      onRecvMode = cb;
    });
    vi.spyOn(ApiTransceiver, "onSaveTransceiverFrequency").mockImplementation(() => {});

    // ドップラーファクターのみ固定値とし、基準周波数の計算は実際の処理を使う
    const freqTrackService = Object.create(FrequencyTrackService.prototype) as FrequencyTrackService;
    freqTrackService.calcDownlinkDopplerFactor = () => Promise.resolve(RX_FACTOR);
    freqTrackService.calcUplinkDopplerFactor = () => Promise.resolve(TX_FACTOR);
    vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
      getSatService: () => null,
      getFrequencyTrackService: () => freqTrackService,
      getActiveSatTransceiverSetting: () => setting,
      addOnChangeActiveSat: (cb: () => void | Promise<void>) => {
        onChangeSat = cb;
      },
    } as unknown as ActiveSatServiceHub);
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  /** フックを使うコンポーネントをマウントし、初期化の完了を待つ */
  async function mountCtrl() {
    let ctrl!: ReturnType<typeof useTransceiverCtrl>;
    app = createApp(
      defineComponent({
        setup() {
          ctrl = useTransceiverCtrl(ref(new Date("2027-01-01T00:00:00.000Z")));
          return () => null;
        },
      })
    );
    app.mount(document.createElement("div"));
    await flush();
    setSatelliteModeSpy.mockClear();
    setFreqSpy.mockClear();
    return ctrl;
  }

  /** 保留中の非同期処理とwatchを進める（周期処理のタイマは進めない） */
  async function flush() {
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
  }

  /** Autoを開始する（画面のAutoボタンと同じ処理） */
  async function startAuto(ctrl: ReturnType<typeof useTransceiverCtrl>): Promise<boolean> {
    const result = await ctrl.startAutoMode();
    useStoreAutoState().tranceiverAuto = result;
    await flush();
    return result;
  }

  /** 周期処理を1回進める */
  const tick = () => vi.advanceTimersByTimeAsync(1000);

  describe("無線機設定の画面が開かれた場合", () => {
    /** 無線機設定の画面が開かれたことを通知する（emitはモックしているため、登録されたハンドラを直接呼ぶ） */
    const openSetting = () => {
      const waits: Promise<void>[] = [];
      emitter.all.get(Constant.GlobalEvent.TRANSCEIVER_SETTING_OPENED)?.forEach((handler) => handler(waits as never));
      return Promise.all(waits);
    };

    it.each([SPLIT, SATELLITE])("%sの場合は、画面と無線機のモードをOffにすること", async (mode) => {
      setting = { ...setting, splitMode: false };
      const ctrl = await mountCtrl();
      await ctrl.changeSatelliteMode(mode);
      await flush();
      setSatelliteModeSpy.mockClear();

      await openSetting();

      expect(ctrl.satelliteMode.value).toBe(UNSET);
      expect(setSatelliteModeSpy).toHaveBeenCalledWith(UNSET);
      expect(autoOffSpy).not.toHaveBeenCalled();
      expect(emitSpy).not.toHaveBeenCalled();
    });

    it("Auto On中の場合は、周波数更新の完了を待たずに、Autoの停止、モードのOffの順に、1回ずつ行うこと", async () => {
      const ctrl = await mountCtrl();
      await startAuto(ctrl);
      setSatelliteModeSpy.mockClear();

      // 無線機設定の画面と同様に、先にAutoの状態をOffにする（タイマを進めずに完了すること）
      useStoreAutoState().tranceiverAuto = false;
      await openSetting();
      await ctrl.stopAutoMode();

      expect(autoOffSpy).toHaveBeenCalledTimes(1);
      expect(setSatelliteModeSpy).toHaveBeenCalledWith(UNSET);
      expect(autoOffSpy.mock.invocationCallOrder[0]).toBeLessThan(setSatelliteModeSpy.mock.invocationCallOrder[0]);
      expect(ctrl.satelliteMode.value).toBe(UNSET);
    });

    it("アンマウント後は、通知を受け取らないこと", async () => {
      await mountCtrl();
      app?.unmount();
      app = null;

      expect(emitter.all.get(Constant.GlobalEvent.TRANSCEIVER_SETTING_OPENED) ?? []).toHaveLength(0);
    });
  });

  describe("Auto Off", () => {
    it("SPLITでは、RxとTxの周波数・運用モードを別々に設定でき、それぞれ無線機へ送信されること", async () => {
      const ctrl = await mountCtrl();
      await ctrl.changeSatelliteMode(SPLIT);
      await flush();

      ctrl.rxFrequency.value = "0145.810.000";
      ctrl.rxOpeMode.value = "FM";
      await flush();
      ctrl.txFrequency.value = "0145.990.000";
      ctrl.txOpeMode.value = "FM-D";
      await flush();

      expect(ctrl.rxFrequency.value).toBe("0145.810.000");
      expect(ctrl.txFrequency.value).toBe("0145.990.000");
      expect(ctrl.rxOpeMode.value).toBe("FM");
      expect(ctrl.txOpeMode.value).toBe("FM-D");
      expect(setFreqSpy).toHaveBeenCalledWith({ downlinkHz: 145810000, downlinkMode: "" }, false);
      expect(setFreqSpy).toHaveBeenCalledWith({ uplinkHz: 145990000, uplinkMode: "" }, false);
      expect(setModeSpy).toHaveBeenCalledWith({ downlinkHz: null, downlinkMode: "FM" });
      expect(setModeSpy).toHaveBeenCalledWith({ uplinkHz: null, uplinkMode: "FM-D" });
    });

    it("モードの変更が、SPLITを含めて無線機へ順に設定されること", async () => {
      const ctrl = await mountCtrl();
      for (const mode of [SATELLITE, SPLIT, UNSET]) {
        await ctrl.changeSatelliteMode(mode);
        await flush();
      }

      expect(setSatelliteModeSpy.mock.calls).toEqual([[SATELLITE], [SPLIT], [UNSET]]);
    });

    it("無線機に設定できなかった場合は、Offに戻して通知すること", async () => {
      const ctrl = await mountCtrl();
      setSatelliteModeSpy.mockImplementation((mode) => Promise.resolve(mode !== SPLIT));

      await ctrl.changeSatelliteMode(SPLIT);
      await flush();

      expect(ctrl.satelliteMode.value).toBe(UNSET);
      expect(setSatelliteModeSpy.mock.calls).toEqual([[SPLIT], [UNSET]]);
      expect(emitSpy).toHaveBeenCalledExactlyOnceWith(
        Constant.GlobalEvent.NOTICE_ERR,
        I18nMsgs.TRANSCEIVER_SPLIT_FAILED.ja
      );
    });

    it("無線機をSATELLITEに設定できなかった場合（SPLITで送信中など）は、Offに戻して通知すること", async () => {
      const ctrl = await mountCtrl();
      setSatelliteModeSpy.mockImplementation((mode) => Promise.resolve(mode !== SATELLITE));

      await ctrl.changeSatelliteMode(SATELLITE);
      await flush();

      expect(ctrl.satelliteMode.value).toBe(UNSET);
      expect(setSatelliteModeSpy.mock.calls).toEqual([[SATELLITE], [UNSET]]);
      expect(emitSpy).toHaveBeenCalledExactlyOnceWith(
        Constant.GlobalEvent.NOTICE_ERR,
        I18nMsgs.TRANSCEIVER_SATELLITE_FAILED.ja
      );
    });

    it("無線機が未接続の場合は、SPLITのままとし、通知しないこと", async () => {
      isReady = false;
      const ctrl = await mountCtrl();
      setSatelliteModeSpy.mockResolvedValue(false);

      await ctrl.changeSatelliteMode(SPLIT);
      await flush();

      expect(ctrl.satelliteMode.value).toBe(SPLIT);
      expect(emitSpy).not.toHaveBeenCalled();
    });

    it("RxとTxのバンドが異なる場合は、TxをRxにそろえてSPLITにすること", async () => {
      const ctrl = await mountCtrl();
      await ctrl.changeSatelliteMode(SATELLITE);
      await flush();
      ctrl.rxFrequency.value = "0435.800.000";
      ctrl.rxOpeMode.value = "USB";
      ctrl.txOpeMode.value = "LSB";
      await flush();

      await ctrl.changeSatelliteMode(SPLIT);
      await flush();

      expect(ctrl.satelliteMode.value).toBe(SPLIT);
      expect(ctrl.rxFrequency.value).toBe("0435.800.000");
      expect(ctrl.txFrequency.value).toBe("0435.800.000");
      expect(ctrl.txOpeMode.value).toBe("USB");
    });

    /** SATELLITE（Rx/Txが別のバンド）からSPLITにする */
    async function changeToSplitFromOtherBand() {
      const ctrl = await mountCtrl();
      await ctrl.changeSatelliteMode(SATELLITE);
      await flush();
      ctrl.rxFrequency.value = "0437.800.000";
      ctrl.rxOpeMode.value = "FM";
      await flush();
      await ctrl.changeSatelliteMode(SPLIT);
      await flush();
      return ctrl;
    }

    /** 無線機からRxの運用モード、周波数が通知された状態にする */
    async function recvRx(downlinkHz: number, downlinkMode: string) {
      onRecvMode(new ApiResponse(true, null, { downlinkHz: null, downlinkMode } as unknown as DownlinkType));
      await onRecvFreq(new ApiResponse(true, null, { downlinkHz, downlinkMode: "" } as DownlinkType));
      await flush();
    }

    it("TxをRxにそろえた後、無線機からSPLITのRxが通知された場合は、Txもその値にそろえること", async () => {
      const ctrl = await changeToSplitFromOtherBand();
      setFreqSpy.mockClear();

      // IC-9700は、サテライトモードと通常のVFOの周波数を別々に保持しているため、異なる値が通知される
      await recvRx(435188500, "USB-D");

      expect([ctrl.rxFrequency.value, ctrl.rxOpeMode.value]).toEqual(["0435.188.500", "USB-D"]);
      expect([ctrl.txFrequency.value, ctrl.txOpeMode.value]).toEqual(["0435.188.500", "USB-D"]);
      expect(setFreqSpy).toHaveBeenCalledWith({ uplinkHz: 435188500, uplinkMode: "" }, false);

      // 以降のダイヤル操作には、Txを連動させない
      await recvRx(435190000, "USB-D");
      expect(ctrl.rxFrequency.value).toBe("0435.190.000");
      expect(ctrl.txFrequency.value).toBe("0435.188.500");
    });

    it("TxをRxにそろえた後、通知の前に画面でTxを変更した場合は、Txを上書きしないこと", async () => {
      const ctrl = await changeToSplitFromOtherBand();
      ctrl.txFrequency.value = "0435.308.500";
      ctrl.diffTxFrequency.value = 1;
      await flush();

      await recvRx(435188500, "FM");

      expect(ctrl.txFrequency.value).toBe("0435.308.500");
    });

    it("RxとTxが同一バンドの場合は、Txを変えずにSPLITにすること", async () => {
      const ctrl = await mountCtrl();
      await ctrl.changeSatelliteMode(SATELLITE);
      await flush();
      ctrl.txFrequency.value = "0145.990.000";
      await flush();

      await ctrl.changeSatelliteMode(SPLIT);
      await flush();

      expect(ctrl.txFrequency.value).toBe("0145.990.000");
      expect(ctrl.rxFrequency.value).toBe("0145.800.000");
    });
  });

  describe("Autoの開始", () => {
    it("衛星設定がSPLITの場合、SPLITを1回だけ設定してAutoを開始すること", async () => {
      const ctrl = await mountCtrl();

      expect(await startAuto(ctrl)).toBe(true);

      expect(ctrl.satelliteMode.value).toBe(SPLIT);
      expect(setSatelliteModeSpy.mock.calls).toEqual([[SPLIT]]);
      expect(initAutoOnSpy).toHaveBeenCalledWith(TX_HZ, RX_HZ, "FM-D", "FM", null);
    });

    it("SPLITを設定できない場合、Offに戻して1回だけ通知し、Autoを開始しないこと", async () => {
      const ctrl = await mountCtrl();
      setSatelliteModeSpy.mockImplementation((mode) => Promise.resolve(mode !== SPLIT));

      expect(await startAuto(ctrl)).toBe(false);

      expect(ctrl.satelliteMode.value).toBe(UNSET);
      expect(setSatelliteModeSpy.mock.calls).toEqual([[SPLIT], [UNSET]]);
      expect(initAutoOnSpy).not.toHaveBeenCalled();
      expect(emitSpy).toHaveBeenCalledExactlyOnceWith(
        Constant.GlobalEvent.NOTICE_ERR,
        I18nMsgs.TRANSCEIVER_SPLIT_FAILED.ja
      );
    });

    it("SATELLITEを設定できない場合（SPLITで送信中など）、Offに戻して1回だけ通知し、Autoを開始しないこと", async () => {
      Object.assign(setting, { satelliteMode: true, splitMode: false });
      const ctrl = await mountCtrl();
      setSatelliteModeSpy.mockImplementation((mode) => Promise.resolve(mode !== SATELLITE));

      expect(await startAuto(ctrl)).toBe(false);

      expect(ctrl.satelliteMode.value).toBe(UNSET);
      expect(setSatelliteModeSpy.mock.calls).toEqual([[SATELLITE], [UNSET]]);
      expect(initAutoOnSpy).not.toHaveBeenCalled();
      expect(emitSpy).toHaveBeenCalledExactlyOnceWith(
        Constant.GlobalEvent.NOTICE_ERR,
        I18nMsgs.TRANSCEIVER_SATELLITE_FAILED.ja
      );
    });

    it("上り/下りが同一バンドでない場合、通知してOffで開始すること", async () => {
      setting.uplink = { uplinkHz: 435000000, uplinkMode: "FM" };
      const ctrl = await mountCtrl();

      expect(await startAuto(ctrl)).toBe(true);

      expect(ctrl.satelliteMode.value).toBe(UNSET);
      expect(emitSpy).toHaveBeenCalledExactlyOnceWith(
        Constant.GlobalEvent.NOTICE_INFO,
        I18nMsgs.TRANSCEIVER_SPLIT_BAND_MISMATCH.ja
      );
    });

    it.each([
      ["SPLIT", SPLIT],
      ["SATELLITE", SATELLITE],
    ])("Auto On中の衛星設定の変更で%sを設定できない場合、AutoをOffにすること", async (_name, newMode) => {
      const isSplit = newMode === SPLIT;
      setting.satelliteMode = isSplit;
      setting.splitMode = !isSplit;
      const ctrl = await mountCtrl();
      await startAuto(ctrl);
      setSatelliteModeSpy.mockImplementation((mode) => Promise.resolve(mode !== newMode));

      setting = { ...setting, satelliteMode: !isSplit, splitMode: isSplit };
      const promise = onChangeSat();
      await vi.advanceTimersByTimeAsync(3000);
      await promise;

      expect(useStoreAutoState().tranceiverAuto).toBe(false);
      expect(autoOffSpy).toHaveBeenCalledTimes(1);
      expect(ctrl.satelliteMode.value).toBe(UNSET);
    });
  });

  describe("Auto On", () => {
    /** ドップラー補正後の周波数（画面表示形式） */
    const RX_SHIFTED = "0145.801.458";
    const TX_SHIFTED = "0145.988.540";

    it.each([
      { name: "衛星固定", mode: FIXED_SAT, rx: RX_SHIFTED, tx: TX_SHIFTED },
      { name: "受信固定", mode: FIXED_RX, rx: "0145.800.000", tx: TX_SHIFTED },
      { name: "送信固定", mode: FIXED_TX, rx: RX_SHIFTED, tx: "0145.990.000" },
    ])("$nameの場合、固定していない側のみ、RxとTxで逆方向に補正されること", async ({ mode, rx, tx }) => {
      setting.dopplerShiftMode = mode;
      const ctrl = await mountCtrl();
      await startAuto(ctrl);

      await tick();

      expect(ctrl.rxFrequency.value).toBe(rx);
      expect(ctrl.txFrequency.value).toBe(tx);
    });

    it("画面でRxを変えても、Txは変わらないこと", async () => {
      const ctrl = await mountCtrl();
      await startAuto(ctrl);
      await tick();

      // Rxを+10kHz動かす（差分は「変更前 - 変更後」）
      ctrl.diffRxFrequency.value = -10000;
      await tick();

      expect(ctrl.rxFrequency.value).toBe("0145.811.458");
      expect(ctrl.txFrequency.value).toBe(TX_SHIFTED);
    });

    it.each([
      { name: "衛星固定", mode: FIXED_SAT, tx: TX_SHIFTED },
      { name: "送信固定", mode: FIXED_TX, tx: "0145.990.000" },
    ])("$nameで無線機のダイヤルでRxを変えても、Txは変わらず、強制送信もされないこと", async ({ mode, tx }) => {
      setting.dopplerShiftMode = mode;
      const ctrl = await mountCtrl();
      await startAuto(ctrl);
      await tick();

      // ダイヤル操作の通知（ドップラー補正の待機）と、変更後のRx周波数
      onDopplerWait(new ApiResponse(true, null, true));
      await onRecvFreq(
        new ApiResponse<UplinkType | DownlinkType>(true, null, { downlinkHz: 145811458, downlinkMode: "" })
      );
      setFreqSpy.mockClear();
      // 待機が解除され、補正が再開されるまで進める
      await vi.advanceTimersByTimeAsync(4000);

      expect(ctrl.txFrequency.value).toBe(tx);
      // 算出した基準周波数から元のRxへ戻る（1Hz未満の切り捨てによる差は許容する）
      expect(["0145.811.457", "0145.811.458"]).toContain(ctrl.rxFrequency.value);
      expect(setFreqSpy.mock.calls.filter(([, isForce]) => isForce)).toEqual([]);
    });

    it("比較：SATELLITEでは、無線機のダイヤルでRxを変えるとTxが連動すること", async () => {
      setting.satelliteMode = true;
      setting.splitMode = false;
      const ctrl = await mountCtrl();
      await startAuto(ctrl);
      await tick();

      await onRecvFreq(
        new ApiResponse<UplinkType | DownlinkType>(true, null, { downlinkHz: 145811458, downlinkMode: "" })
      );
      await tick();

      expect(ctrl.txFrequency.value).not.toBe(TX_SHIFTED);
    });

    it("RxとTxのバンドが異なる場合は、SPLITを飛ばしてOffにし、通知すること", async () => {
      setting.satelliteMode = true;
      setting.splitMode = false;
      setting.uplink = { uplinkHz: 435000000, uplinkMode: "FM" };
      const ctrl = await mountCtrl();
      await startAuto(ctrl);
      setSatelliteModeSpy.mockClear();

      await ctrl.changeSatelliteMode(SPLIT);
      await flush();

      expect(ctrl.satelliteMode.value).toBe(UNSET);
      expect(setSatelliteModeSpy.mock.calls).toEqual([[UNSET]]);
      expect(emitSpy).toHaveBeenCalledExactlyOnceWith(
        Constant.GlobalEvent.NOTICE_INFO,
        I18nMsgs.TRANSCEIVER_SPLIT_BAND_MISMATCH.ja
      );
    });
  });
});
