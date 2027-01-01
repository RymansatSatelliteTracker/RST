import Constant from "@/common/Constant.js";
import { AppConfigModel } from "@/common/model/AppConfigModel.js";
import type { DownlinkType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import type { ApiResponse } from "@/common/types/types.js";
import ApiAppConfig from "@/renderer/api/ApiAppConfig.js";
import ApiTransceiver from "@/renderer/api/ApiTransceiver.js";
import I18nUtil from "@/renderer/common/util/I18nUtil.js";
import type { ModeCoordinatorState } from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverModeCoordinator.js";
import TransceiverModeCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverModeCoordinator.js";
import TransceiverBaseFreqMgr from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverBaseFreqMgr.js";
import TransceiverModeSettingResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeSettingResolver.js";
import TransceiverRecvFreqResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverRecvFreqResolver.js";
import ActiveSatServiceHub from "@/renderer/service/ActiveSatServiceHub.js";
import emitter from "@/renderer/util/EventBus.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";

const createState = (): ModeCoordinatorState => ({
  txFrequency: ref("2430.000.000"),
  rxFrequency: ref("0480.000.000"),
  txOpeMode: ref("FM"),
  rxOpeMode: ref("FM"),
  satelliteMode: ref(Constant.Transceiver.SatelliteMode.UNSET),
  isSatelliteMode: ref(false),
  isSatTrackingModeNormal: ref(true),
  dopplerShiftMode: ref(Constant.Transceiver.DopplerShiftMode.FIXED_SAT),
  savedTxFrequency: ref(""),
  savedRxFrequency: ref(""),
  execTxDopplerShiftCorrection: ref(false),
  execRxDopplerShiftCorrection: ref(false),
  txFrequencyAdjustment: ref("+000.000"),
  rxFrequencyAdjustment: ref("+000.000"),
});

const createCoordinator = (
  autoOn: boolean = false,
  state: ModeCoordinatorState = createState()
): TransceiverModeCoordinator => {
  return new TransceiverModeCoordinator(
    state,
    { tranceiverAuto: autoOn } as never,
    new TransceiverModeSettingResolver(),
    new TransceiverBaseFreqMgr(),
    () => {},
    () => {}
  );
};

describe("TransceiverModeCoordinator.startAutoMode", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("無線機設定が未完了の場合はfalseを返し、isReadyを呼ばないこと", async () => {
    const appConfig = new AppConfigModel();
    appConfig.transceiver.port = "";
    appConfig.transceiver.transceiverId = "IC-9700";
    appConfig.transceiver.baudrateBps = "9600";

    const coordinator = createCoordinator();

    vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
    const getMsgSpy = vi.spyOn(I18nUtil, "getMsg").mockReturnValue("設定未完了");
    const emitSpy = vi.spyOn(emitter, "emit");
    const isReadySpy = vi.spyOn(ApiTransceiver, "isReady").mockResolvedValue({
      status: true,
      data: true,
      message: null,
    });

    const result = await coordinator.startAutoMode();

    expect(result).toBe(false);
    expect(getMsgSpy).toHaveBeenCalled();
    expect(emitSpy).toHaveBeenCalledWith(Constant.GlobalEvent.NOTICE_INFO, "設定未完了");
    expect(isReadySpy).not.toHaveBeenCalled();
  });

  it("無線機接続が未準備の場合はfalseを返し、エラー通知を行うこと", async () => {
    const appConfig = new AppConfigModel();
    appConfig.transceiver.port = "COM3";
    appConfig.transceiver.transceiverId = "IC-9700";
    appConfig.transceiver.baudrateBps = "9600";

    const coordinator = createCoordinator();

    vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
    const isReadySpy = vi.spyOn(ApiTransceiver, "isReady").mockResolvedValue({
      status: false,
      data: false,
      message: null,
    });
    const getMsgSpy = vi.spyOn(I18nUtil, "getMsg").mockReturnValue("未接続");
    const emitSpy = vi.spyOn(emitter, "emit");

    const result = await coordinator.startAutoMode();

    expect(result).toBe(false);
    expect(isReadySpy).toHaveBeenCalledTimes(1);
    expect(getMsgSpy).toHaveBeenCalled();
    expect(emitSpy).toHaveBeenCalledWith(Constant.GlobalEvent.NOTICE_ERR, "未接続");
  });

  it.each([
    Constant.Transceiver.DopplerShiftMode.FIXED_SAT,
    Constant.Transceiver.DopplerShiftMode.FIXED_RX,
    Constant.Transceiver.DopplerShiftMode.FIXED_TX,
  ])("アクティブ衛星の固定モード（%s）がメイン画面の固定モードへ設定されること", async (dopplerShiftMode) => {
    const appConfig = new AppConfigModel();
    appConfig.transceiver.port = "COM3";
    appConfig.transceiver.transceiverId = "IC-9700";
    appConfig.transceiver.baudrateBps = "9600";
    appConfig.transceiver.autoTrackingIntervalSec = "1";

    // 衛星設定とは異なる値を初期値にしておく
    const state = createState();
    state.dopplerShiftMode.value = "INITIAL";
    const coordinator = createCoordinator(false, state);

    vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
    vi.spyOn(ApiTransceiver, "isReady").mockResolvedValue({ status: true, data: true, message: null });
    vi.spyOn(ApiTransceiver, "setSatelliteMode").mockResolvedValue(true);
    vi.spyOn(ApiTransceiver, "transceiverInitAutoOn").mockResolvedValue(undefined);
    vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
      getSatService: () => null,
      getActiveSatTransceiverSetting: () => ({
        downlink: { downlinkHz: 435633000, downlinkMode: "USB" },
        uplink: { uplinkHz: 145970000, uplinkMode: "LSB" },
        beacon: null,
        satelliteMode: false,
        satTrackMode: null,
        dopplerShiftMode,
        toneHz: null,
      }),
    } as unknown as ActiveSatServiceHub);

    const result = await coordinator.startAutoMode();

    expect(result).toBe(true);
    expect(state.dopplerShiftMode.value).toBe(dopplerShiftMode);
  });

  it.each([
    { satelliteMode: true, expected: Constant.Transceiver.SatelliteMode.SATELLITE },
    { satelliteMode: false, expected: Constant.Transceiver.SatelliteMode.UNSET },
  ])(
    "衛星設定のサテライトモードが$satelliteModeの場合、無線機へモード「$expected」を設定すること",
    async ({ satelliteMode, expected }) => {
      const appConfig = new AppConfigModel();
      appConfig.transceiver.port = "COM3";
      appConfig.transceiver.transceiverId = "IC-9700";
      appConfig.transceiver.baudrateBps = "9600";
      appConfig.transceiver.autoTrackingIntervalSec = "1";

      const state = createState();
      const coordinator = createCoordinator(false, state);

      vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
      vi.spyOn(ApiTransceiver, "isReady").mockResolvedValue({ status: true, data: true, message: null });
      const setSatelliteModeSpy = vi.spyOn(ApiTransceiver, "setSatelliteMode").mockResolvedValue(true);
      vi.spyOn(ApiTransceiver, "transceiverInitAutoOn").mockResolvedValue(undefined);
      vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
        getSatService: () => null,
        getActiveSatTransceiverSetting: () => ({
          downlink: { downlinkHz: 435633000, downlinkMode: "USB" },
          uplink: { uplinkHz: 145970000, uplinkMode: "LSB" },
          beacon: null,
          satelliteMode,
          satTrackMode: null,
          dopplerShiftMode: Constant.Transceiver.DopplerShiftMode.FIXED_SAT,
          toneHz: null,
        }),
      } as unknown as ActiveSatServiceHub);

      expect(await coordinator.startAutoMode()).toBe(true);

      expect(setSatelliteModeSpy).toHaveBeenCalledExactlyOnceWith(expected);
      expect(state.satelliteMode.value).toBe(expected);
    }
  );

  it("固定モードを設定しない指定の場合、メイン画面の固定モードが維持されること", async () => {
    const appConfig = new AppConfigModel();
    appConfig.transceiver.port = "COM3";
    appConfig.transceiver.transceiverId = "IC-9700";
    appConfig.transceiver.baudrateBps = "9600";
    appConfig.transceiver.autoTrackingIntervalSec = "1";

    // 手動選択された固定モードを想定する
    const state = createState();
    state.dopplerShiftMode.value = Constant.Transceiver.DopplerShiftMode.FIXED_TX;
    const coordinator = createCoordinator(false, state);

    vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
    vi.spyOn(ApiTransceiver, "isReady").mockResolvedValue({ status: true, data: true, message: null });
    vi.spyOn(ApiTransceiver, "setSatelliteMode").mockResolvedValue(true);
    vi.spyOn(ApiTransceiver, "transceiverInitAutoOn").mockResolvedValue(undefined);
    vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
      getSatService: () => null,
      getActiveSatTransceiverSetting: () => ({
        downlink: { downlinkHz: 435633000, downlinkMode: "USB" },
        uplink: { uplinkHz: 145970000, uplinkMode: "LSB" },
        beacon: null,
        satelliteMode: false,
        satTrackMode: null,
        dopplerShiftMode: Constant.Transceiver.DopplerShiftMode.FIXED_RX,
        toneHz: null,
      }),
    } as unknown as ActiveSatServiceHub);

    const result = await coordinator.startAutoMode({ applyDopplerShiftMode: false });

    expect(result).toBe(true);
    expect(state.dopplerShiftMode.value).toBe(Constant.Transceiver.DopplerShiftMode.FIXED_TX);
  });
  it("onBeforeAutoOnを指定した場合、無線機へのAuto開始連携の直前に呼ばれ、その変更が連携されること", async () => {
    const appConfig = new AppConfigModel();
    appConfig.transceiver.port = "COM3";
    appConfig.transceiver.transceiverId = "IC-9700";
    appConfig.transceiver.baudrateBps = "9600";
    appConfig.transceiver.autoTrackingIntervalSec = "1";

    const state = createState();
    const coordinator = createCoordinator(false, state);

    vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
    vi.spyOn(ApiTransceiver, "isReady").mockResolvedValue({ status: true, data: true, message: null });
    vi.spyOn(ApiTransceiver, "setSatelliteMode").mockResolvedValue(true);
    const initAutoOnSpy = vi.spyOn(ApiTransceiver, "transceiverInitAutoOn").mockResolvedValue(undefined);
    vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
      getSatService: () => null,
      getActiveSatTransceiverSetting: () => ({
        downlink: { downlinkHz: 435633000, downlinkMode: "USB" },
        uplink: { uplinkHz: 145970000, uplinkMode: "LSB" },
        beacon: { beaconHz: 435610000, beaconMode: "CW" },
        satelliteMode: true,
        satTrackMode: null,
        dopplerShiftMode: Constant.Transceiver.DopplerShiftMode.FIXED_RX,
        toneHz: null,
      }),
    } as unknown as ActiveSatServiceHub);

    // Beaconの引き継ぎを想定し、Rxをビーコン側へ切り替える
    const onBeforeAutoOn = vi.fn(() => {
      // 呼ばれた時点で衛星設定の周波数が設定済みであること
      expect(state.rxFrequency.value).toBe("0435.633.000");
      expect(initAutoOnSpy).not.toHaveBeenCalled();
      state.rxFrequency.value = "0435.610.000";
      state.rxOpeMode.value = "CW";
      return Promise.resolve();
    });

    const result = await coordinator.startAutoMode({ applyDopplerShiftMode: false, onBeforeAutoOn });

    expect(result).toBe(true);
    expect(onBeforeAutoOn).toHaveBeenCalledTimes(1);
    expect(initAutoOnSpy).toHaveBeenCalledWith(145970000, 435610000, "LSB", "CW", null);
    // 固定モードは設定しない指定のため維持される
    expect(state.dopplerShiftMode.value).toBe(Constant.Transceiver.DopplerShiftMode.FIXED_SAT);
    // Autoモード終了時の戻り先は、衛星設定の周波数（Beaconへの切替前）
    expect(state.savedRxFrequency.value).toBe("0435.633.000");
  });

  describe("無線機からの受信処理のスキップ", () => {
    /** サテライトモードが有効な衛星で、Autoを開始できる状態にする */
    const setupMocks = () => {
      const appConfig = new AppConfigModel();
      appConfig.transceiver.port = "COM3";
      appConfig.transceiver.transceiverId = "FT-897";
      appConfig.transceiver.baudrateBps = "9600";
      appConfig.transceiver.autoTrackingIntervalSec = "0.5";

      vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
      vi.spyOn(ApiTransceiver, "isReady").mockResolvedValue({ status: true, data: true, message: null });
      vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
        getSatService: () => null,
        getActiveSatTransceiverSetting: () => ({
          downlink: { downlinkHz: 437800000, downlinkMode: "USB" },
          uplink: { uplinkHz: 145990000, uplinkMode: "LSB" },
          beacon: null,
          satelliteMode: true,
          satTrackMode: null,
          dopplerShiftMode: Constant.Transceiver.DopplerShiftMode.FIXED_SAT,
          toneHz: null,
        }),
      } as unknown as ActiveSatServiceHub);

      return {
        setSatelliteModeSpy: vi.spyOn(ApiTransceiver, "setSatelliteMode").mockResolvedValue(true),
        initAutoOnSpy: vi.spyOn(ApiTransceiver, "transceiverInitAutoOn").mockResolvedValue(undefined),
      };
    };

    it("サテライトモードの切替で読み取られた無線機の周波数が、Auto開始の連携中に届いても、衛星設定のRx周波数が維持されること", async () => {
      const state = createState();
      state.rxFrequency.value = "0437.805.000";
      const coordinator = createCoordinator(false, state);
      const resolver = new TransceiverRecvFreqResolver(
        {
          rxFrequency: state.rxFrequency,
          rxFrequencyAdjustment: state.rxFrequencyAdjustment,
          txBaseFreq: ref(0),
          rxBaseFreq: ref(0),
          isBeaconMode: ref(false),
        },
        { tranceiverAuto: false } as never,
        new TransceiverBaseFreqMgr(),
        ref(new Date()),
        () => 500,
        () => {},
        () => 0
      );
      // useTransceiverCtrlの受信イベントハンドラと同じ呼び出し
      const recvRxFreq = async (downlinkHz: number) => {
        await resolver.applyFromTransceiver(
          { status: true, data: { downlinkHz } } as unknown as ApiResponse<UplinkType | DownlinkType>,
          coordinator.isRecvProcSkip
        );
      };

      const { initAutoOnSpy } = setupMocks();
      initAutoOnSpy.mockImplementation(() => recvRxFreq(437805000));

      expect(await coordinator.startAutoMode()).toBe(true);

      expect(initAutoOnSpy).toHaveBeenCalledWith(145990000, 437800000, "LSB", "USB", null);
      expect(state.rxFrequency.value).toBe("0437.800.000");

      // Auto開始処理の完了後は、受信した周波数が反映されること
      await recvRxFreq(437801000);
      expect(state.rxFrequency.value).toBe("0437.801.000");
    });

    it("サテライトモードの設定に失敗した場合も、スキップが解除されること", async () => {
      const coordinator = createCoordinator();
      const { setSatelliteModeSpy, initAutoOnSpy } = setupMocks();
      vi.spyOn(I18nUtil, "getMsg").mockReturnValue("設定失敗");
      const emitSpy = vi.spyOn(emitter, "emit");
      setSatelliteModeSpy.mockImplementation(() => {
        expect(coordinator.isRecvProcSkip).toBe(true);
        return Promise.resolve(false);
      });

      expect(await coordinator.startAutoMode()).toBe(false);

      expect(emitSpy).toHaveBeenCalledWith(Constant.GlobalEvent.NOTICE_ERR, "設定失敗");
      expect(initAutoOnSpy).not.toHaveBeenCalled();
      expect(coordinator.isRecvProcSkip).toBe(false);
    });

    it("Auto開始の連携で例外が発生した場合も、スキップが解除されること", async () => {
      const coordinator = createCoordinator();
      const { initAutoOnSpy } = setupMocks();
      initAutoOnSpy.mockRejectedValue(new Error("連携エラー"));

      await expect(coordinator.startAutoMode()).rejects.toThrow("連携エラー");

      expect(coordinator.isRecvProcSkip).toBe(false);
    });
  });
});
