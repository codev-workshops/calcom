import dayjs from "@calcom/dayjs";
import { describe, expect, it } from "vitest";

import { formatBookingTime, getDestinationCalendars, isTeamMemberAttendee } from "./buildCancellationEvent";
import type { BookingToCancel } from "./validateCancellation";

describe("isTeamMemberAttendee", () => {
  const hostEmails = new Set(["host@example.com"]);

  it("never treats the first attendee (booker) as a team member", () => {
    expect(isTeamMemberAttendee(0, "host@example.com", hostEmails)).toBe(false);
  });

  it("treats later attendees that are hosts as team members", () => {
    expect(isTeamMemberAttendee(1, "host@example.com", hostEmails)).toBe(true);
    expect(isTeamMemberAttendee(1, "guest@example.com", hostEmails)).toBe(false);
  });

  it("returns false when the event has no hosts", () => {
    expect(isTeamMemberAttendee(1, "host@example.com", new Set())).toBe(false);
  });
});

describe("getDestinationCalendars", () => {
  const bookingCalendar = { id: 1 };
  const userCalendar = { id: 2 };
  const build = (destinationCalendar: unknown, userDestinationCalendar: unknown) =>
    ({
      destinationCalendar,
      user: { destinationCalendar: userDestinationCalendar },
    }) as unknown as BookingToCancel;

  it("prefers the booking destination calendar", () => {
    expect(getDestinationCalendars(build(bookingCalendar, userCalendar))).toEqual([bookingCalendar]);
  });

  it("falls back to the user's destination calendar", () => {
    expect(getDestinationCalendars(build(null, userCalendar))).toEqual([userCalendar]);
  });

  it("returns an empty list when none is set", () => {
    expect(getDestinationCalendars(build(null, null))).toEqual([]);
  });
});

describe("formatBookingTime", () => {
  it("formats a date and returns an empty string when missing", () => {
    const date = new Date("2026-01-01T10:00:00Z");
    expect(formatBookingTime(date)).toBe(dayjs(date).format());
    expect(formatBookingTime(null)).toBe("");
  });
});
