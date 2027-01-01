import Constant from "@/common/Constant.js";
import { AppConfigTransceiver } from "@/common/model/AppConfigModel.js";
import TransceiverService from "@/main/service/TransceiverSerivice.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FakeSerialComm from "../transceiver/controller/helpers/FakeSerialComm.js";
import IcomRadioSimulator from "../transceiver/controller/helpers/IcomRadioSimulator.js";
import { CIV_IC9700 } from "../transceiver/controller/helpers/icomControllerTestUtil.js";

vi.mock("@/main/common/SerialComm.js", async () => ({
  default: (await import("../transceiver/controller/helpers/FakeSerialComm.js")).default,
}));
vi.mock("@/main/main.js", () => ({
  fireIpcEvent: vi.fn(),
  getMainWindow: vi.fn(() => ({ webContents: { send: vi.fn() } })),
}));
vi.mock("@/main/util/AppMainLogger.js", () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/main/util/I18nUtil4Main.js", () => ({ default: { getMsg: vi.fn(() => "msg") } }));

describe("TransceiverService.resetDevice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSerialComm.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("SPLIT中に無線機を切断する場合は、無線機のSPLITをOffにしてから切断すること", async () => {
    const sim = new IcomRadioSimulator(CIV_IC9700);
    FakeSerialComm.responder = sim.respond;
    const config = new AppConfigTransceiver();
    config.port = "COM1";
    config.baudrateBps = "19200";
    config.makerId = Constant.Transceiver.MakerId.ICOM;
    config.transceiverId = Constant.Transceiver.TransceiverId.ICOM_IC9700;
    config.civAddress = "A2";
    config.autoTrackingIntervalSec = "1";
    const service = TransceiverService.getInstance();
    await service.restart(config);
    expect(await service.setSatelliteMode(Constant.Transceiver.SatelliteMode.SPLIT)).toBe(true);
    expect(sim.isSplit).toBe(true);

    const promise = service.resetDevice();
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(sim.isSplit).toBe(false);
    expect((await service.isTransceiverReady()).status).toBe(false);
  });
});
