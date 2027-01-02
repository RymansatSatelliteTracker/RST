import Constant from "@/common/Constant.js";
import type { ModeCoordinatorState } from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverModeCoordinator.js";
import TransceiverModeCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverModeCoordinator.js";
import TransceiverBaseFreqMgr from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverBaseFreqMgr.js";
import TransceiverTrackingSession from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverTrackingSession.js";
import TransceiverModeSettingResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeSettingResolver.js";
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

const createCoordinator = (session?: TransceiverTrackingSession): TransceiverModeCoordinator => {
  return new TransceiverModeCoordinator(
    createState(),
    { tranceiverAuto: false } as never,
    new TransceiverModeSettingResolver(),
    new TransceiverBaseFreqMgr(),
    () => {},
    () => {},
    session
  );
};

describe("TransceiverModeCoordinator.stopUpdateFreq", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("タイマID未設定の場合、falseを返すこと", () => {
    const coordinator = createCoordinator();

    const result = coordinator.stopUpdateFreq();

    expect(result).toBe(false);
  });

  it("タイマID設定済みの場合、停止してtrueを返すこと", () => {
    const coordinator = createCoordinator();
    const clearIntervalSpy = vi.spyOn(global, "clearInterval");
    const timerId = setInterval(() => {}, 1000);
    coordinator.setTimerId(timerId);

    const result = coordinator.stopUpdateFreq();

    expect(result).toBe(true);
    expect(clearIntervalSpy).toHaveBeenCalledWith(timerId);

    const secondResult = coordinator.stopUpdateFreq();
    expect(secondResult).toBe(false);
  });

  it("タイマの有無によらず、実行中の周波数更新を無効にすること", () => {
    const session = new TransceiverTrackingSession();
    const coordinator = createCoordinator(session);
    const isActive = session.capture();
    expect(isActive()).toBe(true);

    coordinator.stopUpdateFreq();

    expect(isActive()).toBe(false);
    expect(session.capture()()).toBe(true);
  });
});
