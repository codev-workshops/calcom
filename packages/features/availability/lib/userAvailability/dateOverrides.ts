import type { Dayjs } from "@calcom/dayjs";
import dayjs from "@calcom/dayjs";
import type { TimeRange } from "@calcom/types/schedule";

type AvailabilityWithDate = { date?: Date | null; startTime: Date; endTime: Date };

/**
 * Turns dated availability entries into UTC time ranges, keeping those that start or end within
 * [dateFrom, dateTo] (inclusive).
 */
export function getDateOverridesInRange(
  availability: AvailabilityWithDate[],
  dateFrom: Dayjs,
  dateTo: Dayjs
): TimeRange[] {
  const dateOverrides: TimeRange[] = [];
  for (const override of availability) {
    if (!override.date) continue;
    const startTime = dayjs.utc(override.startTime);
    const endTime = dayjs.utc(override.endTime);
    const overrideStartDate = dayjs.utc(override.date).hour(startTime.hour()).minute(startTime.minute());
    const overrideEndDate = dayjs.utc(override.date).hour(endTime.hour()).minute(endTime.minute());
    if (
      overrideStartDate.isBetween(dateFrom, dateTo, null, "[]") ||
      overrideEndDate.isBetween(dateFrom, dateTo, null, "[]")
    ) {
      dateOverrides.push({
        start: overrideStartDate.toDate(),
        end: overrideEndDate.toDate(),
      });
    }
  }
  return dateOverrides;
}
