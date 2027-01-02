import Constant from "@/common/Constant.js";
import { ActiveSatelliteGroupModel, ActiveSatelliteModel } from "@/common/model/ActiveSatModel.js";
import type { AppConfigModel } from "@/common/model/AppConfigModel.js";
import type { OmmItem } from "@/common/model/OmmModel.js";
import ApiActiveSat from "@/renderer/api/ApiActiveSat.js";
import ApiAppConfig from "@/renderer/api/ApiAppConfig.js";
import ActiveSatHelper from "@/renderer/common/util/ActiveSatHelper.js";
import useSatelliteSelectBox from "@/renderer/components/organisms/SatelliteSelectBox/useSatelliteSelectBox.js";
import ActiveSatServiceHub from "@/renderer/service/ActiveSatServiceHub.js";
import { useStoreAutoState } from "@/renderer/store/useStoreAutoState.js";
import type { SelectOption } from "@/renderer/types/vue-types.js";
import emitter from "@/renderer/util/EventBus.js";
import { createPinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, ref, type App } from "vue";

const GROUP_ID = 1;

/**
 * 衛星グループ情報を生成する
 */
function createSatGrp(mainSatId: number): ActiveSatelliteGroupModel {
  const grp = new ActiveSatelliteGroupModel();
  grp.activeSatelliteGroupId = GROUP_ID;
  grp.mainSatelliteId = mainSatId;
  grp.mainSatelliteOmm = {} as OmmItem;
  return grp;
}

/**
 * 衛星リストを生成する
 */
function createSats(satIds: number[]): ActiveSatelliteModel[] {
  return satIds.map((satId) => {
    const sat = new ActiveSatelliteModel();
    sat.satelliteId = satId;
    sat.satelliteName = `SAT${satId}`;
    return sat;
  });
}

let app: App | null = null;

/**
 * フックをマウントする
 */
function mountHook() {
  const items = ref<SelectOption[]>([]);
  const holder: { hook?: ReturnType<typeof useSatelliteSelectBox> } = {};
  app = createApp({
    setup() {
      holder.hook = useSatelliteSelectBox(items);
      return () => null;
    },
  });
  app.use(createPinia());
  app.mount(document.createElement("div"));
  return { items, ...holder.hook! };
}

/**
 * フックが依存するAPIをモックする
 */
function mockEnvironment(mainSatId: number, satIds: number[]) {
  vi.spyOn(ActiveSatServiceHub.getInstance(), "addOnChangeActiveSat").mockImplementation(() => {});
  vi.spyOn(ApiActiveSat, "getActiveSatelliteGroup").mockResolvedValue(createSatGrp(mainSatId));
  vi.spyOn(ActiveSatHelper, "fetchActiveSats").mockResolvedValue(createSats(satIds));
  const appConfig = { mainDisplay: { activeSatelliteId: mainSatId } } as unknown as AppConfigModel;
  vi.spyOn(ApiAppConfig, "getAppConfig").mockResolvedValue(appConfig);
  const storeSpy = vi.spyOn(ApiAppConfig, "storeAppConfig").mockResolvedValue(undefined as never);
  const refreshSpy = vi.spyOn(ApiActiveSat, "refreshAppConfig").mockResolvedValue();
  return { appConfig, storeSpy, refreshSpy };
}

describe("useSatelliteSelectBox 起動時の選択復元", () => {
  afterEach(() => {
    app?.unmount();
    app = null;
    vi.restoreAllMocks();
  });

  it("保存済みのアクティブ衛星（2つ目）を選択し、AppConfigを更新しないこと", async () => {
    const { storeSpy, refreshSpy } = mockEnvironment(20, [10, 20, 30]);

    const { items, selectedSatId } = mountHook();
    await vi.waitFor(() => expect(items.value).toHaveLength(3));
    await vi.waitFor(() => expect(selectedSatId.value).toBe(20));

    expect(storeSpy).not.toHaveBeenCalled();
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it("保存済みのアクティブ衛星が選択肢にない場合は先頭を選択し、AppConfigを更新すること", async () => {
    const { appConfig, storeSpy, refreshSpy } = mockEnvironment(99, [10, 20, 30]);

    const { items, selectedSatId } = mountHook();
    await vi.waitFor(() => expect(items.value).toHaveLength(3));
    await vi.waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(selectedSatId.value).toBe(10));

    expect(storeSpy).toHaveBeenCalledTimes(1);
    expect(appConfig.mainDisplay.activeSatelliteId).toBe(10);
  });

  it("衛星を更新する場合は、AutoをOffにして選択を通知した後に、ActiveSatServiceHubを更新すること", async () => {
    const { refreshSpy } = mockEnvironment(20, [10, 20, 30]);
    const { items, updateAppConfig } = mountHook();
    await vi.waitFor(() => expect(items.value).toHaveLength(3));
    const autoStore = useStoreAutoState();
    autoStore.tranceiverAuto = true;

    const logs: string[] = [];
    const onSelected = () => logs.push(`選択の通知 Auto=${autoStore.tranceiverAuto}`);
    refreshSpy.mockImplementation(() => {
      logs.push("更新");
      return Promise.resolve();
    });
    emitter.on(Constant.GlobalEvent.ACTIVE_SAT_SELECTED, onSelected);
    await updateAppConfig("30");
    emitter.off(Constant.GlobalEvent.ACTIVE_SAT_SELECTED, onSelected);

    expect(logs).toEqual(["選択の通知 Auto=false", "更新"]);
  });
});
