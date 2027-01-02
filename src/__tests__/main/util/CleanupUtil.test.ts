import CleanupUtil from "@/main/util/CleanupUtil.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { errorSpy } = vi.hoisted(() => ({ errorSpy: vi.fn<(msg: string) => void>() }));
vi.mock("@/main/util/AppMainLogger.js", () => ({ default: { error: errorSpy } }));

describe("CleanupUtil.runSteps", () => {
  beforeEach(() => {
    errorSpy.mockClear();
  });

  it("前の段階の完了を待ってから、順に行うこと", async () => {
    const logs: string[] = [];
    await CleanupUtil.runSteps([
      {
        name: "1",
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          logs.push("1");
        },
      },
      { name: "2", run: () => logs.push("2") },
    ]);

    expect(logs).toEqual(["1", "2"]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("同期、非同期のどちらのエラーが起きても、残りの段階を行い、失敗した段階を記録すること", async () => {
    const last = vi.fn();
    await CleanupUtil.runSteps([
      {
        name: "同期",
        run: () => {
          throw new Error("失敗1");
        },
      },
      { name: "非同期", run: () => Promise.reject(new Error("失敗2")) },
      { name: "最後", run: last },
    ]);

    expect(last).toHaveBeenCalledOnce();
    expect(errorSpy.mock.calls.map(([msg]) => msg)).toEqual([
      expect.stringContaining("同期 Error: 失敗1"),
      expect.stringContaining("非同期 Error: 失敗2"),
    ]);
  });
});
