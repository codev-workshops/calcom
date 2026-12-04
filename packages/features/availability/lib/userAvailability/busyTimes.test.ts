import { describe, expect, it } from "vitest";

import { buildDetailedBusyTimes, toDayjsDateRanges } from "./busyTimes";

describe("buildDetailedBusyTimes", () => {
  const calendarBusyTimes = [
    {
      start: new Date("2025-03-30T00:30:00Z"),
      end: "2025-03-30T01:30:00+01:00",
      title: "Meeting",
      source: "google",
      userId: 5,
    },
  ];
  const fromLimits = [{ start: "2025-03-31T00:00:00.000Z", end: "2025-04-01T00:00:00.000Z", title: "limit" }];
  const fromTeamLimits = [{ start: "2025-04-02T00:00:00.000Z", end: "2025-04-03T00:00:00.000Z" }];

  it("normalises calendar busy times to UTC ISO strings and appends limit busy times", () => {
    expect(
      buildDetailedBusyTimes({
        calendarBusyTimes,
        withSource: true,
        busyTimesFromLimits: fromLimits,
        busyTimesFromTeamLimits: fromTeamLimits,
      })
    ).toEqual([
      {
        start: "2025-03-30T00:30:00.000Z",
        end: "2025-03-30T00:30:00.000Z",
        title: "Meeting",
        source: "google",
        userId: 5,
      },
      ...fromLimits,
      ...fromTeamLimits,
    ]);
  });

  it("drops the source unless requested", () => {
    const [busy] = buildDetailedBusyTimes({
      calendarBusyTimes,
      withSource: undefined,
      busyTimesFromLimits: [],
      busyTimesFromTeamLimits: [],
    });
    expect(busy.source).toBeUndefined();
    expect(busy.title).toBe("Meeting");
  });

  it("returns an empty list when nothing is busy", () => {
    expect(
      buildDetailedBusyTimes({
        calendarBusyTimes: [],
        withSource: false,
        busyTimesFromLimits: [],
        busyTimesFromTeamLimits: [],
      })
    ).toEqual([]);
  });
});

describe("toDayjsDateRanges", () => {
  it("converts busy times to dayjs ranges and keeps only start and end", () => {
    const [range] = toDayjsDateRanges([
      { start: "2025-10-26T00:30:00.000Z", end: new Date("2025-10-26T02:30:00Z"), title: "x" },
    ]);
    expect(Object.keys(range)).toEqual(["start", "end"]);
    expect(range.start.toISOString()).toBe("2025-10-26T00:30:00.000Z");
    expect(range.end.toISOString()).toBe("2025-10-26T02:30:00.000Z");
  });
});
