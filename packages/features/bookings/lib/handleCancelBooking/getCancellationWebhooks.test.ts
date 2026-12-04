import { describe, expect, it } from "vitest";

import { getEventTypeInfo, getWebhookOrganizerUserId } from "./getCancellationWebhooks";
import type { BookingToCancel } from "./validateCancellation";

const buildBooking = (eventType: Record<string, unknown> | null) =>
  ({ userId: 7, eventType }) as unknown as BookingToCancel;

describe("getEventTypeInfo", () => {
  it("maps event type fields", () => {
    const info = getEventTypeInfo(
      buildBooking({
        title: "Call",
        description: "Desc",
        requiresConfirmation: true,
        price: 10,
        currency: "usd",
        length: 30,
      })
    );
    expect(info).toEqual({
      eventTitle: "Call",
      eventDescription: "Desc",
      requiresConfirmation: true,
      price: 10,
      currency: "usd",
      length: 30,
    });
  });

  it("falls back to null for missing or falsy values", () => {
    expect(getEventTypeInfo(buildBooking({ price: 0, requiresConfirmation: false }))).toEqual({
      eventTitle: null,
      eventDescription: null,
      requiresConfirmation: null,
      price: null,
      currency: null,
      length: null,
    });
  });
});

describe("getWebhookOrganizerUserId", () => {
  it("returns the organizer for non-team bookings", () => {
    expect(getWebhookOrganizerUserId(buildBooking(null), null)).toBe(7);
  });

  it("returns the organizer for managed (child) event types of a team", () => {
    expect(getWebhookOrganizerUserId(buildBooking({ parentId: 3 }), 5)).toBe(7);
  });

  it("returns null for team event types", () => {
    expect(getWebhookOrganizerUserId(buildBooking({ parentId: null }), 5)).toBeNull();
  });
});
