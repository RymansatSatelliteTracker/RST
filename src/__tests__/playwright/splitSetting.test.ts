import type { AppConfigModel, AppConfigSatellite } from "@/common/model/AppConfigModel.js";
import type { Locator, Page } from "playwright/test";
import { expect, test } from "./fixtures";
import { makeTestAppConfig, makeTestDefaultSatellites, TEST_GROUP_ID, TEST_SATS } from "./helpers/beaconTestData";

/**
 * 衛星設定のサテライトモード（Off／SATELLITE／SPLIT）のE2Eテスト
 */

/** 上り/下りのバンドが異なる衛星（SATELLITE） */
const CROSS_BAND_SAT = TEST_SATS.beacon;
/** 上り/下りが同一バンドの衛星（Off） */
const SAME_BAND_SAT = TEST_SATS.noSatMode;

/** 同一バンドではない場合のエラーメッセージ */
const BAND_ERR_MSG = "SPLITを選択した場合、アップリンクとダウンリンクは同じアマチュアバンドで設定してください";

/**
 * テスト用のアプリケーション設定（1つの衛星を、上り/下りとも144MHz帯にする）
 */
const makeAppConfig = (): AppConfigModel => {
  const config = makeTestAppConfig();
  const sat = config.satellites.find((s) => s.satelliteId === SAME_BAND_SAT.satelliteId)!;
  sat.uplink1 = { uplinkHz: 145990000, uplinkMode: "FM" };
  sat.downlink1 = { downlinkHz: 145800000, downlinkMode: "FM" };
  // SPLIT対応前に保存された設定を再現する
  config.satellites.forEach((s) => delete (s as Partial<AppConfigSatellite>).enableSplitMode);
  return config;
};

/**
 * 衛星設定ダイアログを開く
 */
const openSatelliteSetting = async (page: Page): Promise<void> => {
  await page
    .locator("div")
    .filter({ hasText: /^衛星$/ })
    .getByRole("img")
    .click();
  await expect(page.getByTestId("group-satellite-list")).toBeVisible();
};

/**
 * グループ内の衛星をダブルクリックし、衛星情報編集ダイアログを開く
 */
const openSatelliteEditor = async (page: Page, satName: string): Promise<Locator> => {
  await page.getByTestId("group-satellite-list").locator(".listitem", { hasText: satName }).dblclick();
  const dialog = page.locator(".v-overlay__content", { has: page.getByTestId("satellite-mode-type") }).last();
  await expect(dialog.getByTestId("satellite-mode-type")).toBeVisible();
  return dialog;
};

/**
 * 保存された衛星設定を返す
 */
const readSavedSatellite = async (page: Page, satelliteId: number): Promise<AppConfigSatellite | undefined> => {
  return await page.evaluate(
    async ({ satelliteId, groupId }) => {
      const api = (window as unknown as { rstApi: { getAppConfig: () => Promise<AppConfigModel> } }).rstApi;
      const config = await api.getAppConfig();
      return config.satellites.find((sat) => sat.satelliteId === satelliteId && sat.groupId === groupId);
    },
    { satelliteId, groupId: TEST_GROUP_ID }
  );
};

test.describe("衛星設定のサテライトモード", () => {
  // アプリ起動と衛星データの読み込みに時間がかかるため、タイムアウトを延ばす
  test.describe.configure({ timeout: 60 * 1000 });
  test.use({ testData: { appConfig: makeAppConfig(), defaultSatellites: makeTestDefaultSatellites() } });

  test("同一バンドの衛星でSPLITを選択すると保存され、開き直しても選択が維持される", async ({ page }) => {
    await openSatelliteSetting(page);
    let dialog = await openSatelliteEditor(page, SAME_BAND_SAT.name);

    // SPLIT対応前に保存された設定は、Offとして表示される
    await expect(dialog.getByRole("radio", { name: "Off", exact: true })).toBeChecked();
    await expect(dialog.getByRole("radio", { name: "ノーマル" })).toBeDisabled();

    // Normal/Reverseは、SATELLITEの場合のみ選択できる
    await dialog.getByRole("radio", { name: "SATELLITE" }).check();
    await expect(dialog.getByRole("radio", { name: "ノーマル" })).toBeEnabled();
    await dialog.getByRole("radio", { name: "SPLIT" }).check();
    await expect(dialog.getByRole("radio", { name: "ノーマル" })).toBeDisabled();
    await expect(dialog.getByRole("radio", { name: "リバース" })).toBeDisabled();

    await dialog.getByRole("button", { name: "OK" }).click();
    await expect(page.getByTestId("satellite-mode-type")).toHaveCount(0);
    const saved = await readSavedSatellite(page, SAME_BAND_SAT.satelliteId);
    expect(saved?.enableSatelliteMode).toBe(false);
    expect(saved?.enableSplitMode).toBe(true);

    dialog = await openSatelliteEditor(page, SAME_BAND_SAT.name);
    await expect(dialog.getByRole("radio", { name: "SPLIT" })).toBeChecked();
  });

  test("上り/下りのバンドが異なる衛星でSPLITを選択すると、エラーになり保存されない", async ({ page }) => {
    await openSatelliteSetting(page);
    const dialog = await openSatelliteEditor(page, CROSS_BAND_SAT.name);
    await expect(dialog.getByRole("radio", { name: "SATELLITE" })).toBeChecked();

    await dialog.getByRole("radio", { name: "SPLIT" }).check();
    await dialog.getByRole("button", { name: "OK" }).click();

    await expect(page.getByText(BAND_ERR_MSG)).toBeVisible();
    await expect(dialog).toBeVisible();
    const saved = await readSavedSatellite(page, CROSS_BAND_SAT.satelliteId);
    expect(saved?.enableSatelliteMode).toBe(true);
    expect(saved?.enableSplitMode).toBeFalsy();
  });
});
