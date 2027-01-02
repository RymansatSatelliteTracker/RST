import { expect, test } from "./fixtures";

// 終了処理の完了を待つ最大時間（AppCloseGuard）に余裕を加えた時間（ミリ秒）
const EXIT_TIMEOUT_MS = 10000;

test("ウィンドウを閉じると、終了処理の後にアプリが終了すること", async ({ electronApp, page }) => {
  // macOSは、ウィンドウを閉じてもアプリを終了しない仕様のため、対象外とする（main.ts の window-all-closed）
  test.skip(process.platform === "darwin", "macOSは、ウィンドウを閉じてもアプリを終了しない");

  await page.waitForLoadState("domcontentloaded");
  const child = electronApp.process();
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));

  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].close();
  });

  const timeout = new Promise<string>((resolve) => setTimeout(() => resolve("TIMEOUT"), EXIT_TIMEOUT_MS));
  expect(await Promise.race([exited, timeout])).toBe(0);
});

test("アプリの終了を要求すると、終了処理の後にアプリが終了すること", async ({ electronApp, page }) => {
  await page.waitForLoadState("domcontentloaded");
  const child = electronApp.process();
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));

  await electronApp.evaluate(({ app }) => {
    app.quit();
  });

  const timeout = new Promise<string>((resolve) => setTimeout(() => resolve("TIMEOUT"), EXIT_TIMEOUT_MS));
  expect(await Promise.race([exited, timeout])).toBe(0);
});
