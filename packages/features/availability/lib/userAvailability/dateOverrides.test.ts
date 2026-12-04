import dayjs from "@calcom/dayjs";
import { describe, expect, it } from "vitest";

import { getDateOverridesInRange } from "./dateOverrides";

const override = (date: string | null, start: string, end: string) => ({
  date: date ? new Date(`${date}T00:00:00Z`) : null,
  startTime: new Date(`1970-01-01T${start}:00Z`),
  endTime: new Date(`1970-01-01T${end}:00Z`),
});

describe("getDateOverridesInRange", () => {
  it("builds UTC ranges for dated entries inside the range and skips weekly entries", () => {
    expect(
      getDateOverridesInRange(
        [override("2025-06-10", "09:00", "12:30"), override(null, "09:00", "17:00")],
        dayjs.utc("2025-06-01T00:00:00Z"),
        dayjs.utc("2025-06-30T23:59:59Z")
      )
    ).toEqual([{ start: new Date("2025-06-10T09:00:00Z"), end: new Date("2025-06-10T12:30:00Z") }]);
  });

  it("drops overrides entirely outside the range", () => {
    expect(
      getDateOverridesInRange(
        [override("2025-07-01", "09:00", "10:00")],
        dayjs.utc("2025-06-01T00:00:00Z"),
        dayjs.utc("2025-06-30T23:59:59Z")
      )
    ).toEqual([]);
  });

  it("keeps an override whose start or end touches the range bounds (inclusive)", () => {
    const dateFrom = dayjs.utc("2025-06-10T10:00:00Z");
    const dateTo = dayjs.utc("2025-06-10T11:00:00Z");
    expect(
      getDateOverridesInRange([override("2025-06-10", "08:00", "10:00")], dateFrom, dateTo)
    ).toHaveLength(1);
    expect(
      getDateOverridesInRange([override("2025-06-10", "11:00", "12:00")], dateFrom, dateTo)
    ).toHaveLength(1);
    expect(
      getDateOverridesInRange([override("2025-06-10", "08:00", "09:59")], dateFrom, dateTo)
    ).toHaveLength(0);
  });

  it("keeps an override that only overlaps the start of the range", () => {
    expect(
      getDateOverridesInRange(
        [override("2025-06-10", "08:00", "12:00")],
        dayjs.utc("2025-06-10T10:00:00Z"),
        dayjs.utc("2025-06-10T13:00:00Z")
      )
    ).toEqual([{ start: new Date("2025-06-10T08:00:00Z"), end: new Date("2025-06-10T12:00:00Z") }]);
  });

  it("uses UTC wall-clock times on a DST transition day regardless of the range's time zone", () => {
    // 2025-03-09 is the US spring-forward day; the override must not shift by the DST offset.
    const dateFrom = dayjs.tz("2025-03-09T00:00:00", "America/New_York");
    const dateTo = dayjs.tz("2025-03-09T23:59:59", "America/New_York");
    expect(getDateOverridesInRange([override("2025-03-09", "14:00", "16:00")], dateFrom, dateTo)).toEqual([
      { start: new Date("2025-03-09T14:00:00Z"), end: new Date("2025-03-09T16:00:00Z") },
    ]);
  });

  it("compares against the absolute range when the range is in a non-UTC zone", () => {
    // 2025-10-26 Europe/London falls back; the local day starts at 2025-10-25T23:00Z.
    const dateFrom = dayjs.tz("2025-10-26T00:00:00", "Europe/London");
    const dateTo = dayjs.tz("2025-10-26T23:59:59", "Europe/London");
    expect(getDateOverridesInRange([override("2025-10-25", "22:00", "23:30")], dateFrom, dateTo)).toEqual([
      { start: new Date("2025-10-25T22:00:00Z"), end: new Date("2025-10-25T23:30:00Z") },
    ]);
    expect(getDateOverridesInRange([override("2025-10-25", "20:00", "22:00")], dateFrom, dateTo)).toEqual([]);
  });
});
