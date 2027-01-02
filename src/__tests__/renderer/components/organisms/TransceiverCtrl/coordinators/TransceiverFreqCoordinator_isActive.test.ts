import type { FreqCoordinatorState } from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverFreqCoordinator.js";
import TransceiverFreqCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverFreqCoordinator.js";
import ActiveSatServiceHub from "@/renderer/service/ActiveSatServiceHub.js";
import FrequencyTrackService from "@/renderer/service/FrequencyTrackService.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";

const BASE_FREQS = { plainRxBaseFreq: 437000000, plainTxBaseFreq: 145900000 };
const INTERVAL_MS = 1000;

describe("TransceiverFreqCoordinator 追尾の停止後の更新", () => {
  let state: FreqCoordinatorState;
  let coordinator: TransceiverFreqCoordinator;

  beforeEach(() => {
    const freqTrackService = Object.create(FrequencyTrackService.prototype) as FrequencyTrackService;
    freqTrackService.calcDownlinkDopplerFactor = () => Promise.resolve(1.00001);
    freqTrackService.calcUplinkDopplerFactor = () => Promise.resolve(0.99999);
    vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
      getFrequencyTrackService: () => freqTrackService,
    } as unknown as ActiveSatServiceHub);

    state = {
      txFrequency: ref("0145.900.000"),
      rxFrequency: ref("0437.000.000"),
      txBaseFreq: ref(BASE_FREQS.plainTxBaseFreq),
      rxBaseFreq: ref(BASE_FREQS.plainRxBaseFreq),
    };
    coordinator = new TransceiverFreqCoordinator(state, ref(new Date("2027-01-01T00:00:00.000Z")));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const UPDATES: { name: string; update: (isActive: () => boolean) => Promise<void> }[] = [
    { name: "Tx", update: (isActive) => coordinator.updateTxFreqByInvertingHeterodyne(INTERVAL_MS, isActive) },
    { name: "Rx", update: (isActive) => coordinator.updateRxFreqWithDopplerShift(INTERVAL_MS, undefined, isActive) },
    {
      name: "Tx（受信固定）",
      update: (isActive) => coordinator.updateTxFreqKeepingRxFixed(BASE_FREQS, 1000, 0, INTERVAL_MS, isActive),
    },
    {
      name: "Rx（送信固定）",
      update: (isActive) => coordinator.updateRxFreqKeepingTxFixed(BASE_FREQS, 0, 1000, INTERVAL_MS, isActive),
    },
  ];

  it.each(UPDATES)("$name：計算を待つ間に停止された場合は、画面の周波数を変えないこと", async ({ update }) => {
    const before = [state.txFrequency.value, state.rxFrequency.value];

    let isActive = true;
    const stopped = update(() => isActive);
    isActive = false;
    await stopped;
    expect([state.txFrequency.value, state.rxFrequency.value]).toEqual(before);

    // 停止されていない場合は更新される
    await update(() => true);
    expect([state.txFrequency.value, state.rxFrequency.value]).not.toEqual(before);
  });
});
