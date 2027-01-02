import E2eWindowUtil from "@/main/util/E2eWindowUtil.js";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("E2eWindowUtil.isHeadless", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    { headless: "1", userDataDir: "C:/tmp/rst-e2e", expected: true },
    { headless: "1", userDataDir: undefined, expected: false },
    { headless: undefined, userDataDir: "C:/tmp/rst-e2e", expected: false },
    { headless: "0", userDataDir: "C:/tmp/rst-e2e", expected: false },
  ])(
    "RST_E2E_HEADLESS=$headless、RST_E2E_USER_DATA_DIR=$userDataDir の場合、$expected を返すこと",
    ({ headless, userDataDir, expected }) => {
      vi.stubEnv("RST_E2E_HEADLESS", headless);
      vi.stubEnv("RST_E2E_USER_DATA_DIR", userDataDir);

      expect(E2eWindowUtil.isHeadless()).toBe(expected);
    }
  );
});
