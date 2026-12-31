import AppCloseGuard from "@/main/util/AppCloseGuard.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/main/util/AppMainLogger.js", () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe("AppCloseGuard.handleClose", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const makeEvent = () => ({ preventDefault: vi.fn() });

  it("終了処理が完了するまでcloseを取り消し、完了後に改めて閉じること", async () => {
    let finish = () => {};
    const onClose = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const resume = vi.fn();
    const guard = new AppCloseGuard(onClose, resume);

    const first = makeEvent();
    guard.handleClose(first);
    await vi.advanceTimersByTimeAsync(1000);
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();

    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(resume).toHaveBeenCalledTimes(1);

    // 改めて閉じる操作は、取り消さない
    const second = makeEvent();
    guard.handleClose(second);
    expect(second.preventDefault).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("終了処理中に再度閉じる操作が行われた場合は、取り消し、終了処理を重複して行わないこと", () => {
    const onClose = vi.fn(() => new Promise<void>(() => {}));
    const guard = new AppCloseGuard(onClose, vi.fn());
    guard.handleClose(makeEvent());

    const second = makeEvent();
    guard.handleClose(second);

    expect(second.preventDefault).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("終了処理が失敗した場合も、閉じること", async () => {
    const resume = vi.fn();
    const guard = new AppCloseGuard(() => Promise.reject(new Error("失敗")), resume);

    guard.handleClose(makeEvent());
    await vi.advanceTimersByTimeAsync(0);

    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("終了処理が5秒以内に完了しない場合は、完了を待たずに閉じること", async () => {
    const resume = vi.fn();
    const guard = new AppCloseGuard(() => new Promise<void>(() => {}), resume);

    guard.handleClose(makeEvent());
    await vi.advanceTimersByTimeAsync(4999);
    expect(resume).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(resume).toHaveBeenCalledTimes(1);
  });
});
