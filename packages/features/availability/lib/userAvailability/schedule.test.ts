import { describe, expect, it } from "vitest";

import {
  buildFallbackSchedule,
  hasScheduleTimezone,
  isUserDefaultSchedule,
  mapTravelSchedules,
  pickPotentialSchedule,
  resolveFinalTimezone,
  resolveScheduleAvailability,
  selectUserDefaultSchedule,
} from "./schedule";

describe("selectUserDefaultSchedule", () => {
  const schedules = [{ id: 1 }, { id: 2 }, { id: 3 }];

  it("returns the schedule matching defaultScheduleId", () => {
    expect(selectUserDefaultSchedule(schedules, 2)).toEqual({ id: 2 });
  });

  it("returns the first schedule when there is no default", () => {
    expect(selectUserDefaultSchedule(schedules, null)).toEqual({ id: 1 });
  });

  it("returns undefined when the default schedule is missing", () => {
    expect(selectUserDefaultSchedule(schedules, 99)).toBeUndefined();
    expect(selectUserDefaultSchedule([], null)).toBeUndefined();
  });
});

describe("pickPotentialSchedule", () => {
  const eventTypeSchedule = { id: 1 };
  const hostSchedule = { id: 2 };
  const userSchedule = { id: 3 };

  it("prefers the event type schedule", () => {
    expect(pickPotentialSchedule({ eventTypeSchedule, hostSchedule, userSchedule })).toBe(eventTypeSchedule);
  });

  it("falls back to the host schedule", () => {
    expect(pickPotentialSchedule({ eventTypeSchedule: null, hostSchedule, userSchedule })).toBe(hostSchedule);
  });

  it("falls back to the user schedule", () => {
    expect(pickPotentialSchedule({ eventTypeSchedule: undefined, hostSchedule: null, userSchedule })).toBe(
      userSchedule
    );
    expect(
      pickPotentialSchedule({ eventTypeSchedule: null, hostSchedule: null, userSchedule: undefined })
    ).toBeUndefined();
  });
});

describe("buildFallbackSchedule", () => {
  it("builds a Monday-Friday 09:00-17:00 UTC schedule in the given time zone", () => {
    expect(buildFallbackSchedule("Europe/London")).toEqual({
      availability: [
        {
          startTime: new Date("1970-01-01T09:00:00Z"),
          endTime: new Date("1970-01-01T17:00:00Z"),
          days: [1, 2, 3, 4, 5],
          date: null,
        },
      ],
      id: 0,
      timeZone: "Europe/London",
    });
  });
});

describe("hasScheduleTimezone", () => {
  it("is true only for a schedule with a non-null time zone", () => {
    expect(hasScheduleTimezone({ timeZone: "Asia/Colombo" })).toBe(true);
    expect(hasScheduleTimezone({ timeZone: "" })).toBe(true);
    expect(hasScheduleTimezone({ timeZone: null })).toBe(false);
    expect(hasScheduleTimezone(undefined)).toBe(false);
    expect(hasScheduleTimezone(null)).toBe(false);
  });
});

describe("resolveFinalTimezone", () => {
  it("uses the calendar time zone when the schedule has none", () => {
    expect(
      resolveFinalTimezone({
        isTimezoneSet: false,
        calendarTimezone: "America/New_York",
        scheduleTimeZone: null,
        fallbackTimeZone: "UTC",
      })
    ).toBe("America/New_York");
  });

  it("ignores the calendar time zone when the schedule has one", () => {
    expect(
      resolveFinalTimezone({
        isTimezoneSet: true,
        calendarTimezone: "America/New_York",
        scheduleTimeZone: "Asia/Kolkata",
        fallbackTimeZone: "UTC",
      })
    ).toBe("Asia/Kolkata");
  });

  it("falls back when neither the calendar nor the schedule has a time zone", () => {
    expect(
      resolveFinalTimezone({
        isTimezoneSet: false,
        calendarTimezone: null,
        scheduleTimeZone: null,
        fallbackTimeZone: "Europe/Berlin",
      })
    ).toBe("Europe/Berlin");
  });
});

describe("isUserDefaultSchedule", () => {
  it("compares schedule ids", () => {
    expect(isUserDefaultSchedule({ id: 1 }, { id: 1 })).toBe(true);
    expect(isUserDefaultSchedule({ id: 1 }, { id: 2 })).toBe(false);
    expect(isUserDefaultSchedule(undefined, { id: 1 })).toBe(false);
    expect(isUserDefaultSchedule({ id: 1 }, null)).toBe(false);
  });
});

describe("resolveScheduleAvailability", () => {
  const scheduleEntry = { days: [1], source: "schedule" };
  const eventTypeEntry = { days: [2], source: "eventType" };
  const userEntry = { days: [3], source: "user" };

  it("uses schedule availability and tags it with the user id", () => {
    expect(
      resolveScheduleAvailability({
        scheduleAvailability: [scheduleEntry],
        eventTypeAvailability: [eventTypeEntry],
        userAvailability: [userEntry],
        userId: 7,
      })
    ).toEqual([{ ...scheduleEntry, userId: 7 }]);
  });

  it("uses event type availability when there is no schedule availability", () => {
    expect(
      resolveScheduleAvailability({
        scheduleAvailability: undefined,
        eventTypeAvailability: [eventTypeEntry],
        userAvailability: [userEntry],
        userId: 7,
      })
    ).toEqual([{ ...eventTypeEntry, userId: 7 }]);
  });

  it("uses user availability when event type availability is empty or missing", () => {
    expect(
      resolveScheduleAvailability({
        scheduleAvailability: null,
        eventTypeAvailability: [],
        userAvailability: [userEntry],
        userId: 7,
      })
    ).toEqual([{ ...userEntry, userId: 7 }]);
    expect(
      resolveScheduleAvailability({
        scheduleAvailability: null,
        eventTypeAvailability: undefined,
        userAvailability: [],
        userId: 7,
      })
    ).toEqual([]);
  });

  it("keeps an empty schedule availability instead of falling back", () => {
    expect(
      resolveScheduleAvailability({
        scheduleAvailability: [],
        eventTypeAvailability: [eventTypeEntry],
        userAvailability: [userEntry],
        userId: 7,
      })
    ).toEqual([]);
  });

  it("returns null when no availability source exists", () => {
    expect(
      resolveScheduleAvailability({
        scheduleAvailability: null,
        eventTypeAvailability: undefined,
        userAvailability: null as unknown as never[],
        userId: 7,
      })
    ).toBeNull();
  });
});

describe("mapTravelSchedules", () => {
  it("converts dates to dayjs and leaves open-ended schedules without an end", () => {
    const [closed, open] = mapTravelSchedules([
      {
        startDate: new Date("2025-03-01T00:00:00Z"),
        endDate: new Date("2025-03-10T00:00:00Z"),
        timeZone: "Asia/Tokyo",
      },
      { startDate: new Date("2025-04-01T00:00:00Z"), endDate: null, timeZone: "Europe/Paris" },
    ]);

    expect(closed.startDate.toISOString()).toBe("2025-03-01T00:00:00.000Z");
    expect(closed.endDate?.toISOString()).toBe("2025-03-10T00:00:00.000Z");
    expect(closed.timeZone).toBe("Asia/Tokyo");
    expect(open.endDate).toBeUndefined();
    expect(open.timeZone).toBe("Europe/Paris");
  });
});
