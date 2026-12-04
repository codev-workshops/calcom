import type { Dayjs } from "@calcom/dayjs";
import dayjs from "@calcom/dayjs";
import type { DateOverride, WorkingHours } from "@calcom/features/schedules/lib/date-ranges";
import { getHolidayEmoji } from "@calcom/lib/holidays/getHolidayEmoji";

import type { GetUserAvailabilityInitialData, IOutOfOfficeData } from "../getUserAvailability";

type Availability = (DateOverride | WorkingHours)[];
type OutOfOfficeDay = NonNullable<GetUserAvailabilityInitialData["outOfOfficeDays"]>[number];

/** Sorted, de-duplicated week days (0 = Sunday) that have working hours. */
export function getWorkingDays(availability: Availability): number[] {
  return Array.from(new Set(availability.flatMap((a) => ("days" in a ? a.days : [])))).sort((a, b) => a - b);
}

/** Start of the OOO range in UTC, never earlier than the start of today. */
function getOutOfOfficeRangeStart(start: Date): Dayjs {
  return dayjs(start).utc().isBefore(dayjs().startOf("day").utc())
    ? dayjs().utc().startOf("day")
    : dayjs(start).utc().startOf("day");
}

function toOutOfOfficeEntry({
  toUser,
  user,
  reason,
  notes,
  showNotePublicly,
}: OutOfOfficeDay): IOutOfOfficeData[string] {
  return {
    fromUser: { id: user.id, displayName: user.name },
    toUser: toUser ? { id: toUser.id, displayName: toUser.name, username: toUser.username } : null,
    reason: reason ? reason.reason : null,
    emoji: reason ? reason.emoji : null,
    notes: showNotePublicly ? notes || null : null,
    showNotePublicly: showNotePublicly ?? false,
  };
}

/** Keys every working day (UTC, `YYYY-MM-DD`) covered by an OOO entry to that entry's details. */
export function buildOutOfOfficeRanges(
  outOfOfficeDays: GetUserAvailabilityInitialData["outOfOfficeDays"],
  availability: Availability
): IOutOfOfficeData {
  if (!outOfOfficeDays || outOfOfficeDays.length === 0) {
    return {};
  }

  return outOfOfficeDays.reduce((acc: IOutOfOfficeData, outOfOfficeDay) => {
    const startDateRange = getOutOfOfficeRangeStart(outOfOfficeDay.start);
    const workingDays = getWorkingDays(availability);
    const endDateRange = dayjs(outOfOfficeDay.end).utc().endOf("day");

    for (let date = startDateRange; date.isBefore(endDateRange); date = date.add(1, "day")) {
      if (!workingDays.includes(date.day())) continue;
      acc[date.format("YYYY-MM-DD")] = toOutOfOfficeEntry(outOfOfficeDay);
    }

    return acc;
  }, {});
}

/**
 * Holidays are stored as midnight UTC, so a slot-sized range (e.g. 10:00-11:00) is widened to whole
 * UTC days to find them.
 */
export function getHolidayLookupRange(startDate: Date, endDate: Date) {
  return {
    startOfDay: dayjs(startDate).utc().startOf("day").toDate(),
    endOfDay: dayjs(endDate).utc().endOf("day").toDate(),
  };
}

/** Keys every holiday (`YYYY-MM-DD`, UTC) that falls on a working day. */
export function buildHolidayBlockedDates(
  holidayDates: { date: string; holiday: { name: string } }[],
  availability: Availability
): IOutOfOfficeData {
  const workingDays = getWorkingDays(availability);
  const result: IOutOfOfficeData = {};

  for (const { date, holiday } of holidayDates) {
    if (!workingDays.includes(dayjs.utc(date).day())) continue;
    result[date] = {
      fromUser: null,
      toUser: null,
      reason: holiday.name,
      emoji: getHolidayEmoji(holiday.name),
    };
  }

  return result;
}

/** Adds holidays to the OOO dates; an OOO entry on the same date wins. */
export function mergeHolidayBlockedDates(
  datesOutOfOffice: IOutOfOfficeData,
  holidayBlockedDates: IOutOfOfficeData
): IOutOfOfficeData {
  const merged: IOutOfOfficeData = { ...datesOutOfOffice };
  for (const [date, holidayData] of Object.entries(holidayBlockedDates)) {
    if (!merged[date]) {
      merged[date] = holidayData;
    }
  }
  return merged;
}
