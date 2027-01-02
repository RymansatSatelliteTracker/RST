import TransceiverTrackingSession from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverTrackingSession.js";
import { describe, expect, it } from "vitest";

describe("TransceiverTrackingSession", () => {
  it("有効期間が更新されるまでは有効で、更新後は無効になること", () => {
    const session = new TransceiverTrackingSession();
    const isActive = session.capture();
    expect(isActive()).toBe(true);

    session.renew();
    expect(isActive()).toBe(false);
  });

  it("更新後に控えた有効期間は有効で、前の有効期間は無効のままであること", () => {
    const session = new TransceiverTrackingSession();
    const isOldActive = session.capture();
    session.renew();
    const isNewActive = session.capture();

    expect(isOldActive()).toBe(false);
    expect(isNewActive()).toBe(true);
  });
});
