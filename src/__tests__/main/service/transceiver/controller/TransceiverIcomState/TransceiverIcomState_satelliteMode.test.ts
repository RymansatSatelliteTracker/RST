import Constant from "@/common/Constant.js";
import TransceiverIcomState from "@/main/service/transceiver/controller/TransceiverIcomState.js";
import { describe, expect, it } from "vitest";

describe("TransceiverIcomState.isSatelliteMode / isTxRxSeparated", () => {
  it.each([
    { mode: Constant.Transceiver.SatelliteMode.UNSET, isSatelliteMode: false, isTxRxSeparated: false },
    { mode: Constant.Transceiver.SatelliteMode.SATELLITE, isSatelliteMode: true, isTxRxSeparated: true },
    { mode: Constant.Transceiver.SatelliteMode.SPLIT, isSatelliteMode: false, isTxRxSeparated: true },
  ])("モードが「$mode」の場合の判定", ({ mode, isSatelliteMode, isTxRxSeparated }) => {
    const state = new TransceiverIcomState();

    state.satelliteMode = mode;

    expect(state.isSatelliteMode).toBe(isSatelliteMode);
    expect(state.isTxRxSeparated).toBe(isTxRxSeparated);
  });
});
