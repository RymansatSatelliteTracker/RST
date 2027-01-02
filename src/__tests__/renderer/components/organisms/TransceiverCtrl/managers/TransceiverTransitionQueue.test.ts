import TransceiverTransitionQueue from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverTransitionQueue.js";
import { describe, expect, it } from "vitest";

describe("TransceiverTransitionQueue", () => {
  it("先の処理が完了してから、要求された順に次の処理を始めること", async () => {
    const queue = new TransceiverTransitionQueue();
    const logs: string[] = [];
    let finishFirst = () => {};

    const first = queue.run(async () => {
      logs.push("1:開始");
      await new Promise<void>((resolve) => (finishFirst = resolve));
      logs.push("1:完了");
    });
    const second = queue.run(() => Promise.resolve(logs.push("2")));
    const third = queue.run(() => Promise.resolve(logs.push("3")));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logs).toEqual(["1:開始"]);

    finishFirst();
    await Promise.all([first, second, third]);
    expect(logs).toEqual(["1:開始", "1:完了", "2", "3"]);
  });

  it("失敗は呼び出し元に通知され、次の処理は行われること", async () => {
    const queue = new TransceiverTransitionQueue();
    const failed = queue.run(() => Promise.reject(new Error("失敗")));
    const next = queue.run(() => Promise.resolve("次の結果"));

    await expect(failed).rejects.toThrow("失敗");
    await expect(next).resolves.toBe("次の結果");
  });
});
