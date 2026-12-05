import dayjs from "@calcom/dayjs";

type ScheduleWithTimeZone = { timeZone: string | null };

export function selectUserDefaultSchedule<T extends { id: number }>(
  schedules: T[],
  defaultScheduleId: number | null
): T | undefined {
  return schedules.filter((schedule) => !defaultScheduleId || schedule.id === defaultScheduleId)[0];
}

/** Event type schedule wins over the host schedule, which wins over the user's default schedule. */
export function pickPotentialSchedule<E, H, U>({
  eventTypeSchedule,
  hostSchedule,
  userSchedule,
}: {
  eventTypeSchedule: E | null | undefined;
  hostSchedule: H | null | undefined;
  userSchedule: U;
}) {
  if (eventTypeSchedule) return eventTypeSchedule;
  if (hostSchedule) return hostSchedule;
  return userSchedule;
}

/** Monday to Friday, 09:00-17:00, used when no schedule is set by or for a user. */
export function buildFallbackSchedule(timeZone: string) {
  return {
    availability: [
      {
        startTime: new Date("1970-01-01T09:00:00Z"),
        endTime: new Date("1970-01-01T17:00:00Z"),
        days: [1, 2, 3, 4, 5],
        date: null,
      },
    ],
    id: 0,
    timeZone,
  };
}

export function hasScheduleTimezone(schedule: ScheduleWithTimeZone | null | undefined): boolean {
  return Boolean(schedule && schedule.timeZone !== null);
}

export function resolveFinalTimezone({
  isTimezoneSet,
  calendarTimezone,
  scheduleTimeZone,
  fallbackTimeZone,
}: {
  isTimezoneSet: boolean;
  calendarTimezone: string | null;
  scheduleTimeZone: string | null | undefined;
  fallbackTimeZone: string;
}): string {
  if (!isTimezoneSet && calendarTimezone) return calendarTimezone;
  return scheduleTimeZone || fallbackTimeZone;
}

export function isUserDefaultSchedule(
  userSchedule: { id: number } | null | undefined,
  schedule: { id: number } | null | undefined
): boolean {
  return Boolean(userSchedule && userSchedule.id === schedule?.id);
}

/**
 * Schedule availability wins; otherwise event type availability when it has entries, else user availability.
 * Returns null when none of them is set.
 */
export function resolveScheduleAvailability<S extends object, E extends object, U extends object>({
  scheduleAvailability,
  eventTypeAvailability,
  userAvailability,
  userId,
}: {
  scheduleAvailability: S[] | null | undefined;
  eventTypeAvailability: E[] | undefined;
  userAvailability: U[];
  userId: number;
}): ((S | E | U) & { userId: number })[] | null {
  const source: (S | E | U)[] | null | undefined =
    scheduleAvailability || (eventTypeAvailability?.length ? eventTypeAvailability : userAvailability);
  if (!source) return null;
  return source.map((availability) => ({ ...availability, userId }));
}

export function mapTravelSchedules(
  travelSchedules: { startDate: Date; endDate: Date | null; timeZone: string }[]
) {
  return travelSchedules.map((schedule) => ({
    startDate: dayjs(schedule.startDate),
    endDate: schedule.endDate ? dayjs(schedule.endDate) : undefined,
    timeZone: schedule.timeZone,
  }));
}
