import dayjs from "@calcom/dayjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildHolidayBlockedDates,
  buildOutOfOfficeRanges,
  getHolidayLookupRange,
  getWorkingDays,
  mergeHolidayBlockedDates,
} from "./outOfOffice";

const workingHours = (days: number[]) => ({
  days,
  startTime: new Date("1970-01-01T09:00:00Z"),
  endTime: new Date("1970-01-01T17:00:00Z"),
});

const dateOverride = {
  date: new Date("2025-06-10T00:00:00Z"),
  startTime: new Date("1970-01-01T09:00:00Z"),
  endTime: new Date("1970-01-01T10:00:00Z"),
};

const oooEntry = (start: string, end: string, overrides: Record<string, unknown> = {}) => ({
  id: 1,
  start: new Date(start),
  end: new Date(end),
  notes: "Back soon",
  showNotePublicly: true,
  user: { id: 10, name: "Alice" },
  toUser: { id: 11, username: "bob", name: "Bob" },
  reason: { id: 1, emoji: "🏝️", reason: "Vacation" },
  ...overrides,
});

describe("getWorkingDays", () => {
  it("returns unique sorted week days and ignores entries without days", () => {
    expect(getWorkingDays([workingHours([5, 1, 3]), workingHours([3, 0]), dateOverride])).toEqual([
      0, 1, 3, 5,
    ]);
  });

  it("returns an empty list without availability", () => {
    expect(getWorkingDays([])).toEqual([]);
  });
});

describe("buildOutOfOfficeRanges", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-01T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns an empty object without OOO entries", () => {
    expect(buildOutOfOfficeRanges(undefined, [workingHours([1])])).toEqual({});
    expect(buildOutOfOfficeRanges([], [workingHours([1])])).toEqual({});
  });

  it("keys each working day in the OOO range by its UTC date", () => {
    // 2025-06-06 is a Friday, 2025-06-09 a Monday.
    const result = buildOutOfOfficeRanges(
      [oooEntry("2025-06-06T00:00:00Z", "2025-06-09T00:00:00Z")],
      [workingHours([1, 2, 3, 4, 5])]
    );

    expect(Object.keys(result)).toEqual(["2025-06-06", "2025-06-09"]);
    expect(result["2025-06-06"]).toEqual({
      fromUser: { id: 10, displayName: "Alice" },
      toUser: { id: 11, displayName: "Bob", username: "bob" },
      reason: "Vacation",
      emoji: "🏝️",
      notes: "Back soon",
      showNotePublicly: true,
    });
    expect(result["2025-06-09"]).not.toBe(result["2025-06-06"]);
  });

  it("starts the range at today when the OOO entry started in the past", () => {
    const result = buildOutOfOfficeRanges(
      [oooEntry("2025-05-20T00:00:00Z", "2025-06-03T00:00:00Z")],
      [workingHours([0, 1, 2, 3, 4, 5, 6])]
    );
    expect(Object.keys(result)).toEqual(["2025-06-01", "2025-06-02", "2025-06-03"]);
  });

  it("uses the injected clock for the start-of-today cutoff", () => {
    const result = buildOutOfOfficeRanges(
      [oooEntry("2025-05-20T00:00:00Z", "2025-06-12T00:00:00Z")],
      [workingHours([0, 1, 2, 3, 4, 5, 6])],
      () => dayjs.utc("2025-06-10T08:00:00Z")
    );
    expect(Object.keys(result)).toEqual(["2025-06-10", "2025-06-11", "2025-06-12"]);
  });

  it("uses the UTC day of an entry given with a non-UTC offset", () => {
    // 2025-06-03T23:30-05:00 is 2025-06-04T04:30Z (a Wednesday).
    const result = buildOutOfOfficeRanges(
      [oooEntry("2025-06-03T23:30:00-05:00", "2025-06-04T23:30:00-05:00")],
      [workingHours([3, 4])]
    );
    expect(Object.keys(result)).toEqual(["2025-06-04", "2025-06-05"]);
  });

  it("is not shifted by a DST transition inside the range", () => {
    vi.setSystemTime(new Date("2025-03-01T00:00:00Z"));
    // US DST starts 2025-03-09; each UTC day must still be listed exactly once.
    const result = buildOutOfOfficeRanges(
      [oooEntry("2025-03-08T00:00:00Z", "2025-03-10T00:00:00Z")],
      [workingHours([0, 1, 2, 3, 4, 5, 6])]
    );
    expect(Object.keys(result)).toEqual(["2025-03-08", "2025-03-09", "2025-03-10"]);
  });

  it("hides private notes and handles missing toUser and reason", () => {
    const result = buildOutOfOfficeRanges(
      [
        oooEntry("2025-06-02T00:00:00Z", "2025-06-02T00:00:00Z", {
          showNotePublicly: false,
          toUser: null,
          reason: null,
        }),
      ],
      [workingHours([1])]
    );
    expect(result["2025-06-02"]).toEqual({
      fromUser: { id: 10, displayName: "Alice" },
      toUser: null,
      reason: null,
      emoji: null,
      notes: null,
      showNotePublicly: false,
    });
  });

  it("lets later entries overwrite earlier ones on the same date", () => {
    const result = buildOutOfOfficeRanges(
      [
        oooEntry("2025-06-02T00:00:00Z", "2025-06-02T00:00:00Z"),
        oooEntry("2025-06-02T00:00:00Z", "2025-06-02T00:00:00Z", { user: { id: 20, name: "Carol" } }),
      ],
      [workingHours([1])]
    );
    expect(result["2025-06-02"].fromUser).toEqual({ id: 20, displayName: "Carol" });
  });
});

describe("getHolidayLookupRange", () => {
  it("widens the range to whole UTC days", () => {
    expect(getHolidayLookupRange(new Date("2025-12-25T10:00:00Z"), new Date("2025-12-25T11:00:00Z"))).toEqual(
      {
        startOfDay: new Date("2025-12-25T00:00:00.000Z"),
        endOfDay: new Date("2025-12-25T23:59:59.999Z"),
      }
    );
  });

  it("uses UTC days for instants given in other zones", () => {
    expect(
      getHolidayLookupRange(new Date("2025-12-25T01:00:00+05:30"), new Date("2025-12-25T23:00:00-08:00"))
    ).toEqual({
      startOfDay: new Date("2025-12-24T00:00:00.000Z"),
      endOfDay: new Date("2025-12-26T23:59:59.999Z"),
    });
  });
});

describe("buildHolidayBlockedDates", () => {
  it("keeps holidays on working days only", () => {
    // 2025-12-25 is a Thursday, 2025-12-27 a Saturday.
    const result = buildHolidayBlockedDates(
      [
        { date: "2025-12-25", holiday: { name: "Christmas Day" } },
        { date: "2025-12-27", holiday: { name: "Saturday Holiday" } },
      ],
      [workingHours([1, 2, 3, 4, 5])]
    );
    expect(Object.keys(result)).toEqual(["2025-12-25"]);
    expect(result["2025-12-25"]).toEqual(
      expect.objectContaining({ fromUser: null, toUser: null, reason: "Christmas Day" })
    );
    expect(result["2025-12-25"].emoji).toEqual(expect.any(String));
  });

  it("returns an empty object without working days", () => {
    expect(
      buildHolidayBlockedDates([{ date: "2025-12-25", holiday: { name: "Christmas Day" } }], [])
    ).toEqual({});
  });
});

describe("mergeHolidayBlockedDates", () => {
  const ooo = { "2025-12-25": { fromUser: { id: 1, displayName: "Alice" }, reason: "Vacation" } };
  const holidays = {
    "2025-12-25": { fromUser: null, reason: "Christmas Day" },
    "2025-12-26": { fromUser: null, reason: "Boxing Day" },
  };

  it("adds holidays without overriding OOO entries", () => {
    const merged = mergeHolidayBlockedDates(ooo, holidays);
    expect(merged).toEqual({
      "2025-12-25": ooo["2025-12-25"],
      "2025-12-26": holidays["2025-12-26"],
    });
    expect(Object.keys(merged)).toEqual(["2025-12-25", "2025-12-26"]);
  });

  it("does not mutate its inputs", () => {
    mergeHolidayBlockedDates(ooo, holidays);
    expect(Object.keys(ooo)).toEqual(["2025-12-25"]);
  });
});
