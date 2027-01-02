import Constant from "@/common/Constant.js";
import { AppConfigModel } from "@/common/model/AppConfigModel.js";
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
import { createApp, defineComponent, ref, watch, type App } from "vue";

const { UNSET, SATELLITE, SPLIT } = Constant.Transceiver.SatelliteMode;

// APIの応答にかかる時間（ミリ秒）と、割り込むタイミング（APIの呼び出し1回ずつずらす）
const API_MS = 10;
const OFFSETS_MS = Array.from({ length: 14 }, (_, i) => i * API_MS + 1);

const SPLIT_SAT = {
  downlink: { downlinkHz: 145800000, downlinkMode: "FM" },
  uplink: { uplinkHz: 145990000, uplinkMode: "FM" },
  beacon: null,
  satelliteMode: false,
  splitMode: true,
  satTrackMode: null,
  dopplerShiftMode: Constant.Transceiver.DopplerShiftMode.FIXED_SAT,
  toneHz: 67,
};
const SATELLITE_SAT = {
  ...SPLIT_SAT,
  downlink: { downlinkHz: 437000000, downlinkMode: "FM" },
  uplink: { uplinkHz: 145900000, uplinkMode: "FM" },
  beacon: { beaconHz: 437100000, beaconMode: "CW" },
  satelliteMode: true,
  splitMode: false,
};

/**
 * 画面側の切り替えの処理中に、別の操作が割り込んだ場合のテスト
 * 個別のタイミングに依存しないよう、APIの応答に時間がかかる状態で、割り込むタイミングを少しずつずらして確認する
 */
describe("useTransceiverCtrl 実行中の処理への割り込み", () => {
  type Ctrl = ReturnType<typeof useTransceiverCtrl>;
  let app: App | null = null;
  let ctrl: Ctrl;
  let setting: typeof SPLIT_SAT | typeof SATELLITE_SAT;
  let noradId: string;
  let onChangeSat: () => void | Promise<void>;
  // メイン側の状態と、メイン側へ送った周波数
  let radio: { mode: string; isAuto: boolean; autoOnMode: string | null };
  // 次に呼ばれたときに1回だけ失敗させるAPI（rejected：falseを返す、error：無線機には反映されるが、例外になる）
  let failure: { api: "mode" | "autoOn" | "autoOff"; type: "rejected" | "error" } | null;
  let lastMainCall: Promise<unknown>;
  // 周波数の更新の周期処理が行われた回数
  let updateCount: number;
  // メイン側の処理にかかる時間（ミリ秒）
  let mainMs: number;
  const sentFreqs: unknown[] = [];

  const delayed = <T>(action: () => T) =>
    new Promise<T>((resolve) => {
      setTimeout(() => resolve(action()), API_MS);
    });

  /** メイン側の処理（ロックにより、要求された順に1つずつ行われる） */
  function callMain<T>(api: "mode" | "autoOn" | "autoOff", action: () => T, canReject = false): Promise<T | boolean> {
    const result = lastMainCall.then(async () => {
      await new Promise((resolve) => setTimeout(resolve, mainMs));
      const type = failure?.api === api && (failure.type === "error" || canReject) ? failure.type : null;
      if (type !== null) {
        failure = null;
      }
      if (type === "rejected") {
        return false;
      }
      const res = action();
      if (type === "error") {
        throw new Error("連携エラー");
      }
      return res;
    });
    lastMainCall = result.catch(() => {});
    return result;
  }

  beforeEach(() => {
    failure = null;
    vi.useFakeTimers();
    vi.spyOn(AppRendererLogger, "error").mockImplementation(() => {});
    vi.spyOn(I18nUtil, "getMsg").mockImplementation((msg) => msg?.ja ?? "");
    vi.spyOn(AppRendererLogger, "debug").mockImplementation(() => {});
    vi.spyOn(AppRendererLogger, "info").mockImplementation(() => {});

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
    vi.spyOn(ApiAppConfig, "getAppConfig").mockImplementation(() => delayed(() => appConfig));
    vi.spyOn(AutoTrackingHelper, "isTransceiverTrackingTimeRange").mockImplementation(() => {
      updateCount += 1;
      return delayed(() => true);
    });

    vi.spyOn(ApiTransceiver, "isReady").mockImplementation(() => delayed(() => new ApiResponse<boolean>(true)));
    vi.spyOn(ApiTransceiver, "setTransceiverFrequency").mockImplementation((freq) => {
      sentFreqs.push(freq);
      return delayed(() => undefined);
    });
    vi.spyOn(ApiTransceiver, "setTransceiverMode").mockImplementation(() => delayed(() => undefined));
    vi.spyOn(ApiTransceiver, "setSatelliteMode").mockImplementation(
      (mode) =>
        callMain(
          "mode",
          () => {
            radio.mode = mode;
            return true;
          },
          mode !== UNSET
        ) as Promise<boolean>
    );
    vi.spyOn(ApiTransceiver, "transceiverInitAutoOn").mockImplementation(
      () =>
        callMain("autoOn", () => {
          radio.isAuto = true;
          radio.autoOnMode = radio.mode;
        }) as Promise<void>
    );
    vi.spyOn(ApiTransceiver, "transceiverAutoOff").mockImplementation(
      () =>
        callMain("autoOff", () => {
          radio.isAuto = false;
        }) as Promise<void>
    );
    vi.spyOn(ApiTransceiver, "dopplerShiftWaitingCallback").mockImplementation(() => {});
    vi.spyOn(ApiTransceiver, "onChangeTransceiverFrequency").mockImplementation(() => {});
    vi.spyOn(ApiTransceiver, "onChangeTransceiverMode").mockImplementation(() => {});
    vi.spyOn(ApiTransceiver, "onSaveTransceiverFrequency").mockImplementation(() => {});

    // ドップラーファクターは、時間とともに変わる値とする（古い計算結果の反映を検出するため）
    const freqTrackService = Object.create(FrequencyTrackService.prototype) as FrequencyTrackService;
    freqTrackService.calcDownlinkDopplerFactor = () => delayed(() => 1.00001 + Date.now() * 1e-18);
    freqTrackService.calcUplinkDopplerFactor = () => delayed(() => 0.99999 + Date.now() * 1e-18);
    vi.spyOn(ActiveSatServiceHub, "getInstance").mockReturnValue({
      getSatService: () => ({ getNoradId: () => noradId }),
      getFrequencyTrackService: () => freqTrackService,
      getActiveSatTransceiverSetting: () => setting,
      addOnChangeActiveSat: (cb: () => void | Promise<void>) => {
        onChangeSat = cb;
      },
    } as unknown as ActiveSatServiceHub);
  });

  afterEach(() => {
    unmount();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function unmount() {
    app?.unmount();
    app = null;
    vi.clearAllTimers();
  }

  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  /** 新しい状態で、メイン画面をマウントする */
  async function mount(sat: typeof SPLIT_SAT | typeof SATELLITE_SAT = SPLIT_SAT) {
    unmount();
    setActivePinia(createPinia());
    failure = null;
    lastMainCall = Promise.resolve();
    updateCount = 0;
    mainMs = API_MS;
    setting = sat;
    noradId = "1";
    radio = { mode: UNSET, isAuto: false, autoOnMode: null };
    app = createApp(
      defineComponent({
        setup() {
          ctrl = useTransceiverCtrl(ref(new Date("2027-01-01T00:00:00.000Z")));
          // TransceiverCtrl.vueと同様に、AutoがOffに変更された場合に停止する
          const autoStore = useStoreAutoState();
          watch(
            () => autoStore.tranceiverAuto,
            (newVal, oldVal) => {
              if (oldVal && !newVal) {
                void ctrl.stopAutoMode();
              }
            }
          );
          return () => null;
        },
      })
    );
    app.mount(document.createElement("div"));
    await wait(500);
  }

  /** Autoボタンと同じ処理 */
  async function toggleAuto() {
    if (!useStoreAutoState().tranceiverAuto) {
      await ctrl.startAutoMode();
    } else {
      await ctrl.stopAutoMode();
    }
  }

  /** 無線機設定の画面を開く（TransceiverSetting.vueと同じ処理） */
  async function openSetting() {
    useStoreAutoState().tranceiverAuto = false;
    const waits: Promise<void>[] = [];
    emitter.emit(Constant.GlobalEvent.TRANSCEIVER_SETTING_OPENED, waits);
    await Promise.allSettled(waits);
  }

  /** 別の衛星に切り替える（useSatelliteSelectBoxと同じ処理） */
  async function changeSat() {
    const newSetting = setting === SATELLITE_SAT ? SPLIT_SAT : SATELLITE_SAT;
    useStoreAutoState().tranceiverAuto = false;
    emitter.emit(Constant.GlobalEvent.ACTIVE_SAT_SELECTED);
    // memo: ActiveSatServiceHubは、衛星、無線設定の順に差し替えた後に通知する
    await delayed(() => (noradId = "2"));
    await delayed(() => undefined);
    await delayed(() => (setting = newSetting));
    await onChangeSat();
  }

  const screen = () => ({ rx: ctrl.rxFrequency.value, tx: ctrl.txFrequency.value, mode: ctrl.satelliteMode.value });

  /** Autoが停止し、以後、画面と無線機への送信に変化がないことを確認する */
  async function expectAutoStopped(label: string) {
    expect(useStoreAutoState().tranceiverAuto, label).toBe(false);
    expect(radio.isAuto, label).toBe(false);
    await wait(API_MS * 2);
    const before = screen();
    sentFreqs.length = 0;
    await wait(5000);
    expect(screen(), label).toEqual(before);
    expect(sentFreqs, label).toEqual([]);
    expect(radio.mode, label).toBe(before.mode);
    expect(useStoreAutoState().tranceiverAuto, label).toBe(false);
  }

  /** 実行中の処理：prepareの状態から、startを始める */
  const RUNNINGS: { name: string; prepare: () => Promise<void>; start: () => Promise<unknown> }[] = [
    { name: "Autoの開始（SPLIT）", prepare: () => mount(), start: toggleAuto },
    { name: "Autoの開始（SATELLITE）", prepare: () => mount(SATELLITE_SAT), start: toggleAuto },
    {
      name: "Autoの開始の順番待ち",
      prepare: async () => {
        await mount();
        const promise = toggleAuto();
        await wait(1500);
        await promise;
      },
      // Autoの停止に時間がかかる間、開始は順番を待つ
      start: () => Promise.all([toggleAuto(), ctrl.startAutoMode()]),
    },
    {
      name: "周波数の更新",
      prepare: async () => {
        await mount();
        const promise = toggleAuto();
        await wait(990);
        await promise;
      },
      start: () => Promise.resolve(),
    },
    {
      name: "Autoの停止",
      prepare: async () => {
        await mount();
        const promise = toggleAuto();
        await wait(1500);
        await promise;
      },
      start: toggleAuto,
    },
    { name: "モードの切り替え", prepare: () => mount(), start: () => ctrl.changeSatelliteMode(SPLIT) },
    {
      name: "Beaconの開始（Auto On）",
      prepare: async () => {
        await mount(SATELLITE_SAT);
        const promise = toggleAuto();
        await wait(1500);
        await promise;
      },
      start: () => ctrl.toggleBeaconMode(),
    },
  ];

  it.each(RUNNINGS)(
    "$nameの途中で無線機設定の画面を開くと、切断の前にAutoとモードがOffになること",
    async ({ prepare, start }) => {
      for (const offset of OFFSETS_MS) {
        await prepare();
        const running = start();
        await wait(offset);

        const opened = openSetting();
        await wait(600);
        await Promise.all([opened, running]);

        const label = `${offset}ms`;
        expect(ctrl.satelliteMode.value, label).toBe(UNSET);
        expect(ctrl.isBeaconMode.value, label).toBe(false);
        expect(radio, label).toMatchObject({ mode: UNSET, isAuto: false });
        await expectAutoStopped(label);
      }
    }
  );

  it.each(RUNNINGS)("$nameの途中で衛星を切り替えると、AutoはOffになること", async ({ prepare, start }) => {
    for (const offset of OFFSETS_MS) {
      await prepare();
      const running = start();
      await wait(offset);

      const changed = changeSat();
      await wait(600);
      await Promise.all([changed, running]);

      await expectAutoStopped(`${offset}ms`);
    }
  });

  it.each(RUNNINGS.flatMap((running) => [UNSET, SATELLITE, SPLIT].map((mode) => ({ ...running, mode }))))(
    "$nameの途中でモードを「$mode」にすると、画面と無線機のモードが一致すること",
    async ({ prepare, start, mode }) => {
      for (const offset of OFFSETS_MS) {
        await prepare();
        const running = start();
        await wait(offset);

        const changed = ctrl.changeSatelliteMode(mode);
        await wait(600);
        await Promise.all([changed, running]);
        await wait(3000);

        const label = `${offset}ms`;
        expect(radio.mode, label).toBe(ctrl.satelliteMode.value);
        expect(radio.isAuto, label).toBe(useStoreAutoState().tranceiverAuto);
      }
    }
  );

  const FAILURES = [
    { failName: "モードの設定を拒否", api: "mode", type: "rejected" },
    { failName: "モードの設定でエラー", api: "mode", type: "error" },
    { failName: "Auto Onの連携でエラー", api: "autoOn", type: "error" },
    { failName: "Auto Offの連携でエラー", api: "autoOff", type: "error" },
  ] as const;
  const INTERRUPTS = [
    { interruptName: "モードをSPLITにする", interrupt: () => ctrl.changeSatelliteMode(SPLIT) },
    { interruptName: "モードをSATELLITEにする", interrupt: () => ctrl.changeSatelliteMode(SATELLITE) },
    { interruptName: "Autoボタンを押す", interrupt: toggleAuto },
    { interruptName: "衛星を切り替える", interrupt: changeSat },
    { interruptName: "無線機設定の画面を開く", interrupt: openSetting },
  ];

  describe.each(FAILURES)("$failName", ({ api, type }) => {
    it.each(RUNNINGS.flatMap((running) => INTERRUPTS.map((interrupt) => ({ ...running, ...interrupt }))))(
      "$nameの途中で$interruptNameと、画面と無線機の状態が一致すること",
      async ({ prepare, start, interrupt }) => {
        for (const offset of OFFSETS_MS) {
          await prepare();
          failure = { api, type };
          const running = start();
          await wait(offset);

          const interrupted = interrupt();
          await wait(800);
          await Promise.all([running, interrupted]);
          await wait(1500);

          const label = `${offset}ms`;
          expect(radio.mode, label).toBe(ctrl.satelliteMode.value);
          expect(radio.isAuto, label).toBe(useStoreAutoState().tranceiverAuto);
          if (radio.isAuto) {
            // Auto Onの場合は、追尾が続いている
            updateCount = 0;
            await wait(1500);
            expect(updateCount, label).toBeGreaterThan(0);
          }
        }
      }
    );
  });

  it("Auto On中の設定更新で、Autoの開始の連携がエラーになった場合は、AutoがOffになること", async () => {
    await mount();
    const started = toggleAuto();
    await wait(1500);
    await started;

    failure = { api: "autoOn", type: "error" };
    setting = { ...SPLIT_SAT, toneHz: 88.5 };
    const changed = Promise.resolve(onChangeSat());
    await wait(500);
    await changed;

    await expectAutoStopped("設定更新");
  });

  it("SPLITを拒否された直後（無線機の応答が遅い場合）にAutoを開始しても、Auto OnのままモードだけがOffにならないこと", async () => {
    for (const offset of OFFSETS_MS) {
      await mount();
      mainMs = 150;
      failure = { api: "mode", type: "rejected" };
      const changed = ctrl.changeSatelliteMode(SPLIT);
      await wait(offset);
      const started = toggleAuto();
      await wait(3000);
      await Promise.all([changed, started]);

      const label = `${offset}ms`;
      expect(useStoreAutoState().tranceiverAuto, label).toBe(true);
      expect(radio, label).toEqual({ mode: SPLIT, isAuto: true, autoOnMode: SPLIT });
      expect(ctrl.satelliteMode.value, label).toBe(SPLIT);
    }
  });

  it("モードの設定が終わってから、無線機設定の画面が切断に進むこと", async () => {
    await mount();
    let isOpened = false;
    void ctrl.changeSatelliteMode(SPLIT);
    void openSetting().then(() => (isOpened = true));
    await wait(API_MS + 1);
    expect(isOpened).toBe(false);

    await wait(API_MS * 3);
    expect(isOpened).toBe(true);
    expect(radio.mode).toBe(UNSET);
  });

  it("Autoの開始中に衛星の設定を変更した場合は、変更後の設定でAutoを開始し直すこと", async () => {
    for (const offset of OFFSETS_MS) {
      await mount();
      const running = toggleAuto();
      await wait(offset);

      // 衛星は変えず、設定をSATELLITEに変更する
      setting = SATELLITE_SAT;
      const changed = Promise.resolve(onChangeSat());
      await wait(600);
      await Promise.all([changed, running]);

      const label = `${offset}ms`;
      expect(useStoreAutoState().tranceiverAuto, label).toBe(true);
      expect(radio, label).toMatchObject({ mode: SATELLITE, isAuto: true, autoOnMode: SATELLITE });
      expect(ctrl.satelliteMode.value, label).toBe(SATELLITE);
    }
  });

  it("衛星を選択した後、通知の前にAutoを開始した場合は、選択後の衛星でAutoになること", async () => {
    for (const offset of OFFSETS_MS) {
      await mount();
      ctrl.rxFrequencyAdjustment.value = "+001.000";

      const changed = changeSat();
      await wait(offset);
      const running = toggleAuto();
      await wait(600);
      await Promise.all([changed, running]);

      const label = `${offset}ms`;
      expect(useStoreAutoState().tranceiverAuto, label).toBe(true);
      expect(radio, label).toMatchObject({ mode: SATELLITE, isAuto: true, autoOnMode: SATELLITE });
      expect(ctrl.satelliteMode.value, label).toBe(SATELLITE);
      // 衛星の変更として扱われ、補正値がリセットされる
      expect(ctrl.rxFrequencyAdjustment.value, label).toBe("+000.000");
    }
  });

  it("Auto Offは、更新間隔を待たずに完了すること", async () => {
    await mount();
    const started = toggleAuto();
    await wait(1500);
    await started;

    let isDone = false;
    void toggleAuto().then(() => (isDone = true));
    await wait(API_MS * 3);

    expect(isDone).toBe(true);
    await expectAutoStopped("Auto Off");
  });

  it("Autoの開始の連携に失敗した場合も、次の操作を行えること", async () => {
    await mount();
    failure = { api: "autoOn", type: "error" };

    const started = ctrl.startAutoMode();
    await wait(500);
    expect(await started).toBe(false);
    expect(useStoreAutoState().tranceiverAuto).toBe(false);
    expect(radio.isAuto).toBe(false);

    const opened = openSetting();
    await wait(500);
    await opened;
    expect(radio).toMatchObject({ mode: UNSET, isAuto: false });
  });
});
