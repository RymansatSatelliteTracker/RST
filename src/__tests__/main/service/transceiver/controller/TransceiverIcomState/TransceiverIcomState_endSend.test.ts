import TransceiverIcomState, { type IcomReqItem } from "@/main/service/transceiver/controller/TransceiverIcomState.js";
import { beforeEach, describe, expect, it } from "vitest";

describe("TransceiverIcomState.beginSend / endSend", () => {
  let state: TransceiverIcomState;

  beforeEach(() => {
    state = new TransceiverIcomState();
    state.setReqRxFreqHz(435000000);
    state.setReqTxFreqHz(145900000);
    state.setReqRxMode("05", "00");
    state.setReqTxMode("05", "00");
  });

  /**
   * 更新フラグがOnの項目を返す
   */
  function updatedItems(): IcomReqItem[] {
    const flags: [IcomReqItem, boolean][] = [
      ["rxFreq", state.isReqRxFreqUpdate],
      ["txFreq", state.isReqTxFreqUpdate],
      ["rxMode", state.isReqRxModeUpdate],
      ["txMode", state.isReqTxModeUpdate],
    ];
    return flags.filter(([, isUpdate]) => isUpdate).map(([item]) => item);
  }

  const ALL: IcomReqItem[] = ["rxFreq", "txFreq", "rxMode", "txMode"];
  const newRequests: Record<IcomReqItem, () => void> = {
    rxFreq: () => state.setReqRxFreqHz(435100000),
    txFreq: () => state.setReqTxFreqHz(145910000),
    rxMode: () => state.setReqRxMode("01", "00"),
    txMode: () => state.setReqTxMode("01", "00"),
  };

  it.each(ALL)("%s：新しい要求がない場合、その項目の更新フラグのみを解除すること", (item) => {
    state.endSend(item, state.beginSend(item));

    expect(updatedItems()).toEqual(ALL.filter((other) => other !== item));
  });

  it.each(ALL)("%s：送信中に新しい要求が届いた場合、更新フラグを残すこと", (item) => {
    const seq = state.beginSend(item);
    newRequests[item]();
    state.endSend(item, seq);

    expect(updatedItems()).toEqual(ALL);
  });

  it.each(ALL)("%s：送信中に他の項目の要求が届いた場合も、更新フラグを解除すること", (item) => {
    const seq = state.beginSend(item);
    ALL.filter((other) => other !== item).forEach((other) => newRequests[other]());
    state.endSend(item, seq);

    expect(updatedItems()).not.toContain(item);
  });

  it("送信中に、同一の値として無視された要求が届いた場合は、更新フラグを解除すること", () => {
    const seq = state.beginSend("rxFreq");
    state.setReqRxFreqHz(435000000);
    state.endSend("rxFreq", seq);

    expect(state.isReqRxFreqUpdate).toBe(false);
  });

  it("送信中に、同じ値の強制設定の要求が届いた場合は、更新フラグを残すこと", () => {
    const seq = state.beginSend("rxFreq");
    state.setReqRxFreqHz(435000000, true);
    state.endSend("rxFreq", seq);

    expect(state.isReqRxFreqUpdate).toBe(true);
  });

  it("送信中にRx周波数の読み取り待ちが始まった場合、破棄した要求を復活させないこと", () => {
    const seq = state.beginSend("rxFreq");
    state.setReqRxFreqHz(435100000);
    state.startRxReadPending();
    state.endSend("rxFreq", seq);

    expect(state.isReqRxFreqUpdate).toBe(false);
  });
});
