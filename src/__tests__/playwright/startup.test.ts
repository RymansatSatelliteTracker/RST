import type { BrowserWindow } from "electron";
import type { JSHandle } from "playwright/test";
import { expect, test } from "./fixtures";

test.describe("起動", () => {
  test("起動チェック", async ({ page }) => {
    // アプリが正常に起動し、ウィンドウが描画されていることを確認する
    const { width, height } = await page.evaluate(() => {
      return {
        width: window.innerWidth,
        height: window.innerHeight,
      };
    });
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
  });

  test("ウィンドウの表示状態が、headlessの指定と一致する", async ({ electronApp, page, headless }) => {
    await page.waitForLoadState("load");
    const browserWindowHandle = (await electronApp.browserWindow(page)) as JSHandle<BrowserWindow>;
    expect(await browserWindowHandle.evaluate((browserWindow) => browserWindow.isVisible())).toBe(!headless);
  });

  test("地図タイルの表示", async ({ page }) => {
    // パッケージ化せずに起動した場合も、地図タイル（dist/tiles）が読み込まれることを確認する
    // memo: Leafletは、読み込みが完了したタイル画像に leaflet-tile-loaded を付与する
    await expect(page.locator(".leaflet-tile-loaded").first()).toBeVisible({ timeout: 15 * 1000 });
  });

  test("ウィンドウの縦幅を縮めても画面全体に縦スクロールバーが出ない", async ({ electronApp, page }) => {
    await expect(page.locator(".no-page-vertical-scroll")).toBeVisible();
    const browserWindowHandle = (await electronApp.browserWindow(page)) as JSHandle<BrowserWindow>;
    await browserWindowHandle.evaluate((browserWindow) => {
      const [width] = browserWindow.getContentSize();
      browserWindow.setContentSize(width, 250);
    });

    // 無線機制御欄が画面の下端を超えても、文書の縦スクロールバーは表示されない。
    await expect
      .poll(() =>
        page.locator(".main_right").evaluate((panel) => panel.getBoundingClientRect().bottom > window.innerHeight)
      )
      .toBe(true);
    await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden");
  });
});
