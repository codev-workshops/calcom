import { describe, expect, it } from "vitest";

import { getVideoCallUrlMetadata, shouldSendCancellationEmails } from "./sendCancellationNotifications";

describe("shouldSendCancellationEmails", () => {
  it("sends for non-platform bookings", () => {
    expect(shouldSendCancellationEmails(undefined, undefined)).toBe(true);
  });

  it("sends for platform bookings only when platform emails are enabled", () => {
    expect(shouldSendCancellationEmails("client", true)).toBe(true);
    expect(shouldSendCancellationEmails("client", false)).toBe(false);
    expect(shouldSendCancellationEmails("client", undefined)).toBe(false);
  });
});

describe("getVideoCallUrlMetadata", () => {
  it("returns the video call url metadata when present", () => {
    expect(getVideoCallUrlMetadata({ videoCallUrl: "https://meet.example.com/x" })).toEqual({
      metadata: { videoCallUrl: "https://meet.example.com/x" },
    });
  });

  it("returns an empty object when missing or invalid", () => {
    expect(getVideoCallUrlMetadata(null)).toEqual({});
    expect(getVideoCallUrlMetadata({})).toEqual({});
    expect(getVideoCallUrlMetadata({ videoCallUrl: 123 })).toEqual({});
  });
});
