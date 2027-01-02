import TransceiverIcomRecvParser from "@/main/service/transceiver/controller/TransceiverIcomRecvParser.js";
import { describe, expect, it } from "vitest";

describe("TransceiverIcomRecvParser.parseIsTransmitting", () => {
  it.each([
    ["受信中（00）", "fefee0a21c0000fd", false],
    ["送信中（01）", "fefee0a21c0001fd", true],
    ["不正な値", "fefee0a21c0002fd", null],
    ["別のコマンドの応答", "fefee0a21a0600fd", null],
    ["タイムアウト", "TIMEOUT", null],
  ])("%s", (_name, recvData, expected) => {
    expect(TransceiverIcomRecvParser.parseIsTransmitting(recvData)).toBe(expected);
  });
});
