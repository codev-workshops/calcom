import { getCalendar } from "@calcom/app-store/_utils/getCalendar";
import type { Dayjs } from "@calcom/dayjs";
import type { BookingRepository } from "@calcom/features/bookings/repositories/BookingRepository";
import {
  getBusyTimesFromLimits,
  getBusyTimesFromTeamLimits,
} from "@calcom/features/busyTimes/lib/getBusyTimesFromLimits";
import { getBusyTimesService } from "@calcom/features/di/containers/BusyTimes";
import { EventTypeRepository } from "@calcom/features/eventtypes/repositories/eventTypeRepository";
import type { PrismaHolidayRepository } from "@calcom/features/holidays/repositories/PrismaHolidayRepository";
import type { PrismaOOORepository } from "@calcom/features/ooo/repositories/PrismaOOORepository";
import type { IRedisService } from "@calcom/features/redis/IRedisService";
import type { DateOverride, WorkingHours } from "@calcom/features/schedules/lib/date-ranges";
import { buildDateRanges, subtract } from "@calcom/features/schedules/lib/date-ranges";
import { getWorkingHours } from "@calcom/lib/availability";
import { stringToDayjsZod } from "@calcom/lib/dayjs";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { getHolidayService } from "@calcom/lib/holidays";
import { HttpError } from "@calcom/lib/http-error";
import { parseBookingLimit } from "@calcom/lib/intervalLimits/isBookingLimits";
import { getPeriodStartDatesBetween as getPeriodStartDatesBetweenUtil } from "@calcom/lib/intervalLimits/utils/getPeriodStartDatesBetween";
import logger from "@calcom/lib/logger";
import { safeStringify } from "@calcom/lib/safeStringify";
import { withReporting } from "@calcom/lib/sentryWrapper";
import type {
  Booking,
  OutOfOfficeEntry,
  OutOfOfficeReason,
  Prisma,
  EventType as PrismaEventType,
  User,
} from "@calcom/prisma/client";
import { SchedulingType } from "@calcom/prisma/enums";
import { EventTypeMetaDataSchema } from "@calcom/prisma/zod-utils";
import type { EventBusyDetails, IntervalLimit, IntervalLimitUnit } from "@calcom/types/Calendar";
import type { TimeRange } from "@calcom/types/schedule";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { findUsersForAvailabilityCheck } from "./findUsersForAvailabilityCheck";
import { buildDetailedBusyTimes, toDayjsDateRanges } from "./userAvailability/busyTimes";
import { getDateOverridesInRange } from "./userAvailability/dateOverrides";
import { parseEventTypeLimits, resolveTeamForBookingLimits } from "./userAvailability/limits";
import {
  buildHolidayBlockedDates,
  buildOutOfOfficeRanges,
  getHolidayLookupRange,
  mergeHolidayBlockedDates,
} from "./userAvailability/outOfOffice";
import {
  buildFallbackSchedule,
  hasScheduleTimezone,
  isUserDefaultSchedule,
  mapTravelSchedules,
  pickPotentialSchedule,
  resolveFinalTimezone,
  resolveScheduleAvailability,
  selectUserDefaultSchedule,
} from "./userAvailability/schedule";
import { buildUserWhere } from "./userAvailability/userQuery";

const log = logger.getSubLogger({ prefix: ["getUserAvailability"] });
const availabilitySchema = z
  .object({
    dateFrom: stringToDayjsZod,
    dateTo: stringToDayjsZod,
    eventTypeId: z.number().optional(),
    username: z.string().optional(),
    userId: z.number().optional(),
    afterEventBuffer: z.number().optional(),
    beforeEventBuffer: z.number().optional(),
    duration: z.number().optional(),
    withSource: z.boolean().optional(),
    returnDateOverrides: z.boolean(),
    bypassBusyCalendarTimes: z.boolean().optional(),
    silentlyHandleCalendarFailures: z.boolean().optional(),
    shouldServeCache: z.boolean().optional(),
  })
  .refine((data) => !!data.username || !!data.userId, "Either username or userId should be filled in.");

export type EventType = Awaited<ReturnType<(typeof UserAvailabilityService)["prototype"]["_getEventType"]>>;

type GetUser = Awaited<ReturnType<(typeof UserAvailabilityService)["prototype"]["_getUser"]>>;

export type GetUserAvailabilityInitialData = {
  user?: GetUser;
  eventType?: EventType;
  currentSeats?: CurrentSeats;
  rescheduleUid?: string | null;
  currentBookings?: (Pick<Booking, "id" | "uid" | "userId" | "startTime" | "endTime" | "title"> & {
    eventType: Pick<
      PrismaEventType,
      "id" | "beforeEventBuffer" | "afterEventBuffer" | "seatsPerTimeSlot"
    > | null;
    _count?: {
      seatsReferences: number;
    };
  })[];
  outOfOfficeDays?: (Pick<OutOfOfficeEntry, "id" | "start" | "end" | "notes" | "showNotePublicly"> & {
    user: Pick<User, "id" | "name">;
    toUser: Pick<User, "id" | "username" | "name"> | null;
    reason: Pick<OutOfOfficeReason, "id" | "emoji" | "reason"> | null;
  })[];
  busyTimesFromLimitsBookings: EventBusyDetails[];
  busyTimesFromLimits?: Map<number, EventBusyDetails[]>;
  eventTypeForLimits?: {
    id: number;
    bookingLimits?: unknown;
    durationLimits?: unknown;
  } | null;
  teamBookingLimits?: Map<number, EventBusyDetails[]>;
  teamForBookingLimits?: {
    id: number;
    bookingLimits?: unknown;
    includeManagedEventsInLimits: boolean;
  } | null;
};

export type GetAvailabilityUser = NonNullable<GetUserAvailabilityInitialData["user"]>;

type GetUserAvailabilityQuery = {
  withSource?: boolean;
  username?: string;
  userId?: number;
  dateFrom: string;
  dateTo: string;
  eventTypeId?: number;
  afterEventBuffer?: number;
  beforeEventBuffer?: number;
  duration?: number;
  returnDateOverrides: boolean;
  bypassBusyCalendarTimes: boolean;
  silentlyHandleCalendarFailures?: boolean;
  shouldServeCache?: boolean;
};

export type CurrentSeats = Awaited<
  ReturnType<(typeof UserAvailabilityService)["prototype"]["_getCurrentSeats"]>
>;

export type GetUserAvailabilityResult = Awaited<
  ReturnType<(typeof UserAvailabilityService)["prototype"]["_getUserAvailability"]>
>;

interface GetUserAvailabilityParamsDTO {
  availability: (DateOverride | WorkingHours)[];
}

export interface IFromUser {
  id: number;
  displayName: string | null;
}

export interface IToUser {
  id: number;
  username: string | null;
  displayName: string | null;
}

export interface IOutOfOfficeData {
  [key: string]: {
    fromUser: IFromUser | null;
    toUser?: IToUser | null;
    reason?: string | null;
    emoji?: string | null;
    notes?: string | null;
    showNotePublicly?: boolean;
  };
}

type GetUsersAvailabilityProps = {
  users: (GetAvailabilityUser & {
    currentBookings?: GetUserAvailabilityInitialData["currentBookings"];
    outOfOfficeDays?: GetUserAvailabilityInitialData["outOfOfficeDays"];
  })[];
  query: Omit<GetUserAvailabilityQuery, "userId" | "username">;
  initialData?: Omit<GetUserAvailabilityInitialData, "user">;
};

export interface IUserAvailabilityService {
  eventTypeRepo: EventTypeRepository;
  oooRepo: PrismaOOORepository;
  bookingRepo: BookingRepository;
  redisClient: IRedisService;
  holidayRepo: PrismaHolidayRepository;
}

export class UserAvailabilityService {
  constructor(public readonly dependencies: IUserAvailabilityService) {}

  // Fetch timezones from outlook or google using delegated credentials (formely known as domain wide delegatiion)
  async getTimezoneFromDelegatedCalendars(user: GetAvailabilityUser): Promise<string | null> {
    if (!user.credentials || user.credentials.length === 0) {
      return null;
    }

    const delegatedCredentials = user.credentials.filter(
      (credential) => credential.type.endsWith("_calendar") && Boolean(credential.delegatedToId)
    );

    if (!delegatedCredentials || delegatedCredentials.length === 0) {
      return null;
    }

    const cacheKey = `user-timezone:${user.id}`;

    try {
      const cachedTimezone = await this.dependencies.redisClient.get<string>(cacheKey);

      if (cachedTimezone) {
        log.debug(`Got timezone ${cachedTimezone} from Redis cache for user ${user.id}`);
        return cachedTimezone;
      }
    } catch (error) {
      log.warn(`Failed to get timezone from Redis cache for user ${user.id}:`, error);
    }

    if (delegatedCredentials.length === 0) {
      return null;
    }

    for (const credential of delegatedCredentials) {
      try {
        const calendar = await getCalendar(credential);
        if (calendar && "getMainTimeZone" in calendar && typeof calendar.getMainTimeZone === "function") {
          const timezone = await calendar.getMainTimeZone();
          if (timezone && timezone !== "UTC") {
            log.debug(`Got timezone ${timezone} from calendar service ${credential.type}`);

            try {
              await this.dependencies.redisClient.set<string>(cacheKey, timezone, { ttl: 3600 * 6 * 1000 }); // 6 hours ttl in ms;
              log.debug(`Cached timezone ${timezone} in Redis for user ${user.id}`);
            } catch (error) {
              log.warn(`Failed to set timezone in Redis cache for user ${user.id}:`, error);
            }

            return timezone;
          }
        }
      } catch (error) {
        log.warn(`Failed to get timezone from calendar service ${credential.type}:`, error);
      }
    }

    return null;
  }

  async _getEventType(id: number) {
    const eventType = await this.dependencies.eventTypeRepo.findByIdForUserAvailability({ id });
    if (!eventType) {
      return eventType;
    }
    return {
      ...eventType,
      metadata: EventTypeMetaDataSchema.parse(eventType.metadata),
    };
  }

  getEventType = withReporting(this._getEventType.bind(this), "getEventType");

  async _getUser(where: Prisma.UserWhereInput) {
    return findUsersForAvailabilityCheck({ where });
  }
  getUser = withReporting(this._getUser.bind(this), "getUser");

  async _getCurrentSeats(
    eventType: {
      id?: number;
      schedulingType?: SchedulingType | null;
      hosts?: {
        user: {
          email: string;
        };
      }[];
    },
    dateFrom: Dayjs,
    dateTo: Dayjs
  ) {
    const { schedulingType, hosts, id } = eventType;
    const hostEmails = hosts?.map((host) => host.user.email);
    const isTeamEvent =
      schedulingType === SchedulingType.MANAGED ||
      schedulingType === SchedulingType.ROUND_ROBIN ||
      schedulingType === SchedulingType.COLLECTIVE;

    const bookings = await this.dependencies.bookingRepo.findAcceptedBookingByEventTypeId({
      eventTypeId: id,
      dateFrom: dateFrom.format(),
      dateTo: dateTo.format(),
    });

    return bookings.map((booking) => {
      const attendees = isTeamEvent
        ? booking.attendees.filter((attendee) => !hostEmails?.includes(attendee.email))
        : booking.attendees;

      return {
        uid: booking.uid,
        startTime: booking.startTime,
        _count: {
          attendees: attendees.length,
        },
      };
    });
  }

  getCurrentSeats = withReporting(this._getCurrentSeats.bind(this), "getCurrentSeats");

  /** This should be called getUsersWorkingHoursAndBusySlots (...and remaining seats, and final timezone) */
  async _getUserAvailability(query: GetUserAvailabilityQuery, initialData?: GetUserAvailabilityInitialData) {
    const {
      username,
      userId,
      dateFrom,
      dateTo,
      eventTypeId,
      afterEventBuffer,
      beforeEventBuffer,
      duration,
      returnDateOverrides,
      bypassBusyCalendarTimes = false,
      silentlyHandleCalendarFailures = false,
      shouldServeCache,
    } = availabilitySchema.parse(query);

    log.debug(
      `EventType: ${eventTypeId} | User: ${username} (ID: ${userId}) - Called with: ${safeStringify({
        query,
      })}`
    );

    if (!dateFrom.isValid() || !dateTo.isValid()) {
      throw new HttpError({ statusCode: 400, message: "Invalid time range given." });
    }

    const user = initialData?.user || (await this.getUser(buildUserWhere({ username, userId })));

    if (!user) {
      throw new HttpError({ statusCode: 404, message: "No user found in getUserAvailability" });
    }

    const eventType = await this.resolveEventType(initialData?.eventType, eventTypeId);

    /* Current logic is if a booking is in a time slot mark it as busy, but seats can have more than one attendee so grab
    current bookings with a seats event type and display them on the calendar, even if they are full */
    const currentSeats = await this.resolveCurrentSeats(
      initialData?.currentSeats,
      eventType,
      dateFrom,
      dateTo
    );

    const userSchedule = selectUserDefaultSchedule(user.schedules, user.defaultScheduleId);

    const hostSchedule = eventType?.hosts?.find((host) => host.user.id === user.id)?.schedule;

    // TODO: It uses default timezone of user. Should we use timezone of team ?
    const fallbackTimezoneIfScheduleIsMissing = eventType?.timeZone || user.timeZone;

    // possible timezones that have been set by or for a user
    const potentialSchedule = pickPotentialSchedule({
      eventTypeSchedule: eventType?.schedule,
      hostSchedule,
      userSchedule,
    });

    // if no schedules set by or for a user, use fallbackSchedule
    const schedule = potentialSchedule ?? buildFallbackSchedule(fallbackTimezoneIfScheduleIsMissing);

    const { bookingLimits, durationLimits } = parseEventTypeLimits(eventType);

    const selectedCalendars = eventType?.useEventLevelSelectedCalendars
      ? EventTypeRepository.getSelectedCalendarsFromUser({ user, eventTypeId: eventType.id })
      : user.userLevelSelectedCalendars;

    const isTimezoneSet = hasScheduleTimezone(potentialSchedule);

    // this timezone is synced with google/outlook calendars timezone usingg delegated credentials
    // it's a fallback for delegated credentials users who want to sync their timezone with third party calendars
    const calendarTimezone = !isTimezoneSet ? await this.getTimezoneFromDelegatedCalendars(user) : null;

    const finalTimezone = resolveFinalTimezone({
      isTimezoneSet,
      calendarTimezone,
      scheduleTimeZone: schedule?.timeZone,
      fallbackTimeZone: fallbackTimezoneIfScheduleIsMissing,
    });

    const busyTimesFromLimits = await this.resolveBusyTimesFromLimits({
      user,
      eventType,
      bookingLimits,
      durationLimits,
      dateFrom,
      dateTo,
      duration,
      finalTimezone,
      initialData,
    });

    const busyTimesFromTeamLimits = await this.resolveBusyTimesFromTeamLimits({
      user,
      eventType,
      dateFrom,
      dateTo,
      finalTimezone,
      initialData,
    });

    const busyTimes = await this.fetchCalendarBusyTimes(username, {
      credentials: user.credentials,
      // TODO: only query what we need after applying limits (shrink date range)
      startTime: dateFrom.toISOString(),
      endTime: dateTo.toISOString(),
      eventTypeId,
      userId: user.id,
      userEmail: user.email,
      username: `${user.username}`,
      beforeEventBuffer,
      afterEventBuffer,
      selectedCalendars,
      seatedEvent: !!eventType?.seatsPerTimeSlot,
      rescheduleUid: initialData?.rescheduleUid || null,
      duration,
      currentBookings: initialData?.currentBookings,
      bypassBusyCalendarTimes,
      silentlyHandleCalendarFailures,
      shouldServeCache,
    });

    if (!busyTimes) {
      return {
        busy: [],
        timeZone: finalTimezone,
        dateRanges: [],
        oooExcludedDateRanges: [],
        workingHours: [],
        dateOverrides: [],
        currentSeats: [],
        datesOutOfOffice: undefined,
      };
    }

    const detailedBusyTimes = buildDetailedBusyTimes({
      calendarBusyTimes: busyTimes,
      withSource: query.withSource,
      busyTimesFromLimits,
      busyTimesFromTeamLimits,
    });

    const isDefaultSchedule = isUserDefaultSchedule(userSchedule, schedule);

    log.debug(
      `EventType: ${eventTypeId} | User: ${username} (ID: ${userId}) - usingSchedule: ${safeStringify({
        chosenSchedule: schedule,
        eventTypeSchedule: eventType?.schedule,
        userSchedule: userSchedule,
        hostSchedule: hostSchedule,
      })}`
    );

    const availability = resolveScheduleAvailability({
      scheduleAvailability: schedule?.availability,
      eventTypeAvailability: eventType?.availability,
      userAvailability: user.availability,
      userId: user.id,
    });

    if (!availability) {
      throw new HttpError({ statusCode: 400, message: ErrorCode.AvailabilityNotFoundInSchedule });
    }

    const workingHours = getWorkingHours({ timeZone: finalTimezone }, availability);

    // NOTE: getSchedule is currently calling this function for every user in a team event
    // but not using these values at all, wasting CPU. Adding this check here temporarily to avoid a larger refactor
    // since other callers do using this data.
    const dateOverrides = returnDateOverrides
      ? this.calculateDateOverrides(availability, dateFrom, dateTo)
      : [];

    const datesOutOfOffice = await this.resolveDatesOutOfOffice({
      userId: user.id,
      dateFrom,
      dateTo,
      availability,
      initialOutOfOfficeDays: initialData?.outOfOfficeDays,
    });

    const { dateRanges, oooExcludedDateRanges } = buildDateRanges({
      dateFrom,
      dateTo,
      availability,
      timeZone: finalTimezone,
      travelSchedules: isDefaultSchedule ? mapTravelSchedules(user.travelSchedules) : [],
      outOfOffice: datesOutOfOffice,
    });

    const formattedBusyTimes = toDayjsDateRanges(detailedBusyTimes);

    const dateRangesInWhichUserIsAvailable = subtract(dateRanges, formattedBusyTimes);
    const dateRangesInWhichUserIsAvailableWithoutOOO = subtract(oooExcludedDateRanges, formattedBusyTimes);

    const result = {
      busy: detailedBusyTimes,
      timeZone: finalTimezone,
      dateRanges: dateRangesInWhichUserIsAvailable,
      oooExcludedDateRanges: dateRangesInWhichUserIsAvailableWithoutOOO,
      workingHours,
      dateOverrides,
      currentSeats,
      datesOutOfOffice,
    };

    log.debug(
      `EventType: ${eventTypeId} | User: ${username} (ID: ${userId}) - Result: ${safeStringify(result)}`
    );

    return result;
  }

  private async resolveEventType(
    initialEventType: EventType | undefined,
    eventTypeId: number | undefined
  ): Promise<EventType | null> {
    const eventType = initialEventType || null;
    if (!eventType && eventTypeId) return this.getEventType(eventTypeId);
    return eventType;
  }

  private async resolveCurrentSeats(
    initialCurrentSeats: CurrentSeats | undefined,
    eventType: EventType | null,
    dateFrom: Dayjs,
    dateTo: Dayjs
  ): Promise<CurrentSeats | null> {
    const currentSeats = initialCurrentSeats || null;
    if (!currentSeats && eventType?.seatsPerTimeSlot) {
      return this.getCurrentSeats(eventType, dateFrom, dateTo);
    }
    return currentSeats;
  }

  private async resolveBusyTimesFromLimits({
    user,
    eventType,
    bookingLimits,
    durationLimits,
    dateFrom,
    dateTo,
    duration,
    finalTimezone,
    initialData,
  }: {
    user: GetAvailabilityUser;
    eventType: EventType | null;
    bookingLimits: IntervalLimit | null;
    durationLimits: IntervalLimit | null;
    dateFrom: Dayjs;
    dateTo: Dayjs;
    duration: number | undefined;
    finalTimezone: string;
    initialData: GetUserAvailabilityInitialData | undefined;
  }): Promise<EventBusyDetails[]> {
    if (initialData?.busyTimesFromLimits && initialData?.eventTypeForLimits) {
      return initialData.busyTimesFromLimits.get(user.id) || [];
    }
    if (!eventType || !(bookingLimits || durationLimits)) {
      return [];
    }
    // Fall back to individual query if not available in initialData
    return getBusyTimesFromLimits(
      bookingLimits,
      durationLimits,
      dateFrom.tz(finalTimezone),
      dateTo.tz(finalTimezone),
      duration,
      eventType,
      initialData?.busyTimesFromLimitsBookings ?? [],
      finalTimezone,
      initialData?.rescheduleUid ?? undefined
    );
  }

  private async resolveBusyTimesFromTeamLimits({
    user,
    eventType,
    dateFrom,
    dateTo,
    finalTimezone,
    initialData,
  }: {
    user: GetAvailabilityUser;
    eventType: EventType | null;
    dateFrom: Dayjs;
    dateTo: Dayjs;
    finalTimezone: string;
    initialData: GetUserAvailabilityInitialData | undefined;
  }): Promise<EventBusyDetails[]> {
    const teamForBookingLimits = resolveTeamForBookingLimits(initialData?.teamForBookingLimits, eventType);

    const teamBookingLimits = parseBookingLimit(teamForBookingLimits?.bookingLimits);

    if (initialData?.teamBookingLimits && teamForBookingLimits) {
      return initialData.teamBookingLimits.get(user.id) || [];
    }
    if (!teamForBookingLimits || !teamBookingLimits) {
      return [];
    }
    // Fall back to individual query if not available in initialData
    return getBusyTimesFromTeamLimits(
      user,
      teamBookingLimits,
      dateFrom.tz(finalTimezone),
      dateTo.tz(finalTimezone),
      teamForBookingLimits.id,
      teamForBookingLimits.includeManagedEventsInLimits,
      finalTimezone,
      initialData?.rescheduleUid ?? undefined
    );
  }

  /** Returns null when fetching busy times fails; the caller then reports no availability. */
  private async fetchCalendarBusyTimes(
    username: string | undefined,
    params: Parameters<ReturnType<typeof getBusyTimesService>["getBusyTimes"]>[0]
  ) {
    try {
      const busyTimesService = getBusyTimesService();
      return await busyTimesService.getBusyTimes(params);
    } catch (error) {
      log.error(`Error fetching busy times for user ${username}:`, error);
      return null;
    }
  }

  private calculateDateOverrides(
    availability: GetUserAvailabilityParamsDTO["availability"],
    dateFrom: Dayjs,
    dateTo: Dayjs
  ): TimeRange[] {
    const calculateDateOverridesSpan = Sentry.startInactiveSpan({ name: "calculateDateOverrides" });
    const dateOverrides = getDateOverridesInRange(availability, dateFrom, dateTo);
    calculateDateOverridesSpan.end();
    return dateOverrides;
  }

  private async resolveDatesOutOfOffice({
    userId,
    dateFrom,
    dateTo,
    availability,
    initialOutOfOfficeDays,
  }: {
    userId: number;
    dateFrom: Dayjs;
    dateTo: Dayjs;
    availability: GetUserAvailabilityParamsDTO["availability"];
    initialOutOfOfficeDays: GetUserAvailabilityInitialData["outOfOfficeDays"];
  }): Promise<IOutOfOfficeData> {
    const outOfOfficeDays =
      initialOutOfOfficeDays ??
      (await this.dependencies.oooRepo.findUserOOODays({
        userId,
        dateFrom: dateFrom.toISOString(),
        dateTo: dateTo.toISOString(),
      }));

    const datesOutOfOffice: IOutOfOfficeData = this.calculateOutOfOfficeRanges(outOfOfficeDays, availability);

    const holidayBlockedDates = await this.calculateHolidayBlockedDates(
      userId,
      dateFrom.toDate(),
      dateTo.toDate(),
      availability
    );

    return mergeHolidayBlockedDates(datesOutOfOffice, holidayBlockedDates);
  }

  getUserAvailability = withReporting(this._getUserAvailability.bind(this), "getUserAvailability");

  getPeriodStartDatesBetween = withReporting(
    (dateFrom: Dayjs, dateTo: Dayjs, period: IntervalLimitUnit, timeZone?: string) =>
      getPeriodStartDatesBetweenUtil(dateFrom, dateTo, period, timeZone),
    "getPeriodStartDatesBetween"
  );

  calculateOutOfOfficeRanges(
    outOfOfficeDays: GetUserAvailabilityInitialData["outOfOfficeDays"],
    availability: GetUserAvailabilityParamsDTO["availability"]
  ): IOutOfOfficeData {
    return buildOutOfOfficeRanges(outOfOfficeDays, availability);
  }

  async _getUsersAvailability({ users, query, initialData }: GetUsersAvailabilityProps) {
    if (users.length >= 50) {
      const userIds = users.map(({ id }) => id).join(", ");
      log.warn(
        `High-load warning: Attempting to fetch availability for ${users.length} users. User IDs: [${userIds}], EventTypeId: [${query.eventTypeId}]`
      );
    }
    return await Promise.all(
      users.map((user) =>
        this._getUserAvailability(
          {
            ...query,
            userId: user.id,
            username: user.username || "",
          },
          initialData
            ? {
                ...initialData,
                user,
                currentBookings: user.currentBookings,
                outOfOfficeDays: user.outOfOfficeDays,
              }
            : undefined
        )
      )
    );
  }

  getUsersAvailability = withReporting(this._getUsersAvailability.bind(this), "getUsersAvailability");

  async calculateHolidayBlockedDates(
    userId: number,
    startDate: Date,
    endDate: Date,
    availability: GetUserAvailabilityParamsDTO["availability"]
  ): Promise<IOutOfOfficeData> {
    const holidaySettings = await this.dependencies.holidayRepo.findUserSettingsSelect({
      userId,
      select: {
        countryCode: true,
        disabledIds: true,
      },
    });

    if (!holidaySettings || !holidaySettings.countryCode) {
      return {};
    }

    const { startOfDay, endOfDay } = getHolidayLookupRange(startDate, endDate);

    const holidayService = getHolidayService();
    const holidayDates = await holidayService.getHolidayDatesInRange(
      holidaySettings.countryCode,
      holidaySettings.disabledIds,
      startOfDay,
      endOfDay
    );

    if (holidayDates.length === 0) {
      return {};
    }

    return buildHolidayBlockedDates(holidayDates, availability);
  }
}
