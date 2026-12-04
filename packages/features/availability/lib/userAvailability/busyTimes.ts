import dayjs from "@calcom/dayjs";
import type { EventBusyDetails } from "@calcom/types/Calendar";

export function buildDetailedBusyTimes({
  calendarBusyTimes,
  withSource,
  busyTimesFromLimits,
  busyTimesFromTeamLimits,
}: {
  calendarBusyTimes: EventBusyDetails[];
  withSource: boolean | undefined;
  busyTimesFromLimits: EventBusyDetails[];
  busyTimesFromTeamLimits: EventBusyDetails[];
}): EventBusyDetails[] {
  return [
    ...calendarBusyTimes.map((busyTime) => ({
      ...busyTime,
      start: dayjs(busyTime.start).toISOString(),
      end: dayjs(busyTime.end).toISOString(),
      title: busyTime.title,
      source: withSource ? busyTime.source : undefined,
    })),
    ...busyTimesFromLimits,
    ...busyTimesFromTeamLimits,
  ];
}

export function toDayjsDateRanges(busyTimes: EventBusyDetails[]) {
  return busyTimes.map((busy) => ({
    start: dayjs(busy.start),
    end: dayjs(busy.end),
  }));
}
