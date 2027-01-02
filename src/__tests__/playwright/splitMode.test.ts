import type { Page } from "playwright/test";
import { expect as baseExpect, test } from "./fixtures";
import { makeTestAppConfig, makeTestDefaultSatellites } from "./helpers/beaconTestData";

/**
 * メイン画面のSPLITモードのE2Eテスト（Auto OFF で確認できるもの）
 * MEMO: Auto ON、無線機への設定は無線機の接続が必要なため、ここでは扱わない（実機での手動テストとする）
 */

// アプリ起動直後は衛星データの読み込みに時間がかかるため、待ち時間を延ばす
const expect = baseExpect.configure({ timeout: 10 * 1000 });

/** Onの色（$green）を表すクラス */
const BTN_ON = /btn_on/;

/** サテライトモードのボタン */
const satelliteModeBtn = (page: Page) => page.getByTestId("satellite-mode-btn");

/** セレクトボックスで選択肢を選ぶ */
const selectOption = async (page: Page, testId: string, optionName: string): Promise<void> => {
  await page.getByTestId(testId).click();
  await page.getByRole("option", { name: optionName, exact: true }).click();
  await expect(page.getByTestId(testId).locator(".v-select__selection")).toHaveText(optionName);
  // 閉じる途中の一覧が残っていると、続けて別のセレクトボックスを開いたときに、同じ名前の選択肢が重複するため
  await expect(page.getByRole("option")).toHaveCount(0);
};

test.describe("SPLITモード（Auto OFF）", () => {
  // アプリ起動と衛星データの読み込みに時間がかかるため、タイムアウトを延ばす
  test.describe.configure({ timeout: 60 * 1000 });
  test.use({ testData: { appConfig: makeTestAppConfig(), defaultSatellites: makeTestDefaultSatellites() } });

  test("SPLITがOnの色で表示され、RxとTxの周波数・運用モードを別々に設定できる", async ({ page }) => {
    const rxFreq = page.getByTestId("rx-frequency");
    const txFreq = page.getByTestId("tx-frequency");
    await expect(satelliteModeBtn(page)).not.toHaveClass(BTN_ON);

    // 未設定 → SATELLITE → SPLIT
    await satelliteModeBtn(page).click();
    await expect(satelliteModeBtn(page)).toHaveText(/^\s*SATELLITE/);
    await satelliteModeBtn(page).click();
    await expect(satelliteModeBtn(page)).toHaveText(/^\s*SPLIT/);
    await expect(satelliteModeBtn(page)).toHaveClass(BTN_ON);

    // Normal/Reverse、Beaconは使用できない
    await expect(page.getByRole("button", { name: "Normal" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Reverse" })).toBeDisabled();
    await expect(page.getByTestId("beacon-btn")).toBeDisabled();

    // Rxの周波数を変えても、Txは変わらない（kHzの1の位を+1）
    const rxBefore = (await rxFreq.textContent()) ?? "";
    const txBefore = (await txFreq.textContent()) ?? "";
    await rxFreq.locator("span").nth(7).click();
    await expect(rxFreq).not.toHaveText(rxBefore);
    await expect(txFreq).toHaveText(txBefore);

    // RxとTxに別々の運用モードを設定できる
    await selectOption(page, "rx-ope-mode", "USB");
    await selectOption(page, "tx-ope-mode", "LSB");
    await expect(page.getByTestId("rx-ope-mode").locator(".v-select__selection")).toHaveText("USB");

    // SPLIT → 未設定：RxとTxがそろう
    await satelliteModeBtn(page).click();
    await expect(satelliteModeBtn(page)).not.toHaveClass(BTN_ON);
    await expect.poll(async () => (await rxFreq.textContent()) === (await txFreq.textContent())).toBe(true);
  });

  test("SPLITのまま無線機設定の画面を開くと、Offに戻る", async ({ page }) => {
    await satelliteModeBtn(page).click();
    await satelliteModeBtn(page).click();
    await expect(satelliteModeBtn(page)).toHaveText(/^\s*SPLIT/);

    // 無線機設定のアイコン（左から2番目）
    await page.locator(".menu__item").nth(1).click();
    await expect(page.locator(".dialog_box")).toBeVisible();

    await expect(satelliteModeBtn(page)).not.toHaveClass(BTN_ON);
  });
});
