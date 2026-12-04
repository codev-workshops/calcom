import { describe, expect, it } from "vitest";

import { parseEventTypeLimits, resolveTeamForBookingLimits } from "./limits";

describe("parseEventTypeLimits", () => {
  it("parses booking and duration limits that have entries", () => {
    expect(
      parseEventTypeLimits({ bookingLimits: { PER_DAY: 2 }, durationLimits: { PER_WEEK: 120 } })
    ).toEqual({ bookingLimits: { PER_DAY: 2 }, durationLimits: { PER_WEEK: 120 } });
  });

  it("returns null for missing, empty or non-object limits", () => {
    expect(parseEventTypeLimits(null)).toEqual({ bookingLimits: null, durationLimits: null });
    expect(parseEventTypeLimits(undefined)).toEqual({ bookingLimits: null, durationLimits: null });
    expect(parseEventTypeLimits({ bookingLimits: {}, durationLimits: {} })).toEqual({
      bookingLimits: null,
      durationLimits: null,
    });
    expect(parseEventTypeLimits({ bookingLimits: "PER_DAY", durationLimits: 5 })).toEqual({
      bookingLimits: null,
      durationLimits: null,
    });
  });

  it("returns null for limits with invalid values", () => {
    expect(parseEventTypeLimits({ bookingLimits: { PER_DAY: "two" } }).bookingLimits).toBeNull();
    expect(parseEventTypeLimits({ durationLimits: { PER_WEEK: "long" } }).durationLimits).toBeNull();
  });
});

describe("resolveTeamForBookingLimits", () => {
  const initialTeam = { id: 1, bookingLimits: { PER_DAY: 1 }, includeManagedEventsInLimits: false };
  const eventTypeTeam = { id: 2, bookingLimits: { PER_DAY: 2 }, includeManagedEventsInLimits: false };
  const parentTeam = { id: 3, bookingLimits: { PER_DAY: 3 }, includeManagedEventsInLimits: true };

  it("prefers the prefetched team", () => {
    expect(resolveTeamForBookingLimits(initialTeam, { team: eventTypeTeam })).toBe(initialTeam);
  });

  it("falls back to the event type team when nothing was prefetched", () => {
    expect(resolveTeamForBookingLimits(null, { team: eventTypeTeam, parent: { team: parentTeam } })).toBe(
      eventTypeTeam
    );
  });

  it("uses the parent team only when it counts managed events", () => {
    expect(resolveTeamForBookingLimits(undefined, { team: null, parent: { team: parentTeam } })).toBe(
      parentTeam
    );
    expect(
      resolveTeamForBookingLimits(undefined, {
        team: null,
        parent: { team: { ...parentTeam, includeManagedEventsInLimits: false } },
      })
    ).toBeNull();
  });

  it("returns null without an event type", () => {
    expect(resolveTeamForBookingLimits(undefined, null)).toBeNull();
  });
});
