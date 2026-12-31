import TransceiverIcomState from "@/main/service/transceiver/controller/TransceiverIcomState.js";
import { describe, expect, it } from "vitest";

describe("TransceiverIcomState Tx周波数の送信間引き", () => {
  /**
   * Tx周波数を要求し、送信済みにする
   */
  function send(state: TransceiverIcomState, freqHz: number) {
    state.setReqTxFreqHz(freqHz);
    const seq = state.beginSend("txFreq");
    state.endSend("txFreq", seq);
    state.markTxFreqSent(freqHz, seq);
  }

  it("前回送信した値との差が閾値未満の場合のみ、送信不要と判定すること", () => {
    const state = new TransceiverIcomState();
    expect(state.shouldSendTxFreq(500)).toBe(true);
    send(state, 145900000);

    state.setReqTxFreqHz(145900499);
    expect(state.shouldSendTxFreq(500)).toBe(false);
    state.setReqTxFreqHz(145899500);
    expect(state.shouldSendTxFreq(500)).toBe(true);
  });

  it("強制設定、運用モードの変更、requestTxResendの後は、差が閾値未満でも送信が必要と判定すること", () => {
    const state = new TransceiverIcomState();
    send(state, 145900000);
    state.setReqTxFreqHz(145900000, true);
    expect(state.shouldSendTxFreq(500)).toBe(true);

    send(state, 145900001);
    state.setReqTxMode("05", "00");
    expect(state.shouldSendTxFreq(500)).toBe(true);

    send(state, 145900002);
    state.requestTxResend();
    expect(state.shouldSendTxFreq(500)).toBe(true);
    expect(state.isReqTxFreqUpdate).toBe(true);
    expect(state.isReqTxModeUpdate).toBe(true);
  });

  it("送信の完了を待つ間に強制設定が届いた場合は、次も送信が必要と判定すること", () => {
    const state = new TransceiverIcomState();
    state.setReqTxFreqHz(145900000);
    const seq = state.beginSend("txFreq");
    state.setReqTxFreqHz(145900000, true);
    state.endSend("txFreq", seq);
    state.markTxFreqSent(145900000, seq);

    expect(state.isReqTxFreqUpdate).toBe(true);
    expect(state.shouldSendTxFreq(500)).toBe(true);
  });
});
