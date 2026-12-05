import { enrichHostsWithDelegationCredentials } from "@calcom/app-store/delegationCredential";
import dayjs from "@calcom/dayjs";
import { groupHostsByGroupId } from "@calcom/lib/bookings/hostGroupUtils";
import { ErrorCode } from "@calcom/lib/errorCodes";
import getOrgIdFromMemberOrTeamId from "@calcom/lib/getOrgIdFromMemberOrTeamId";
import { safeStringify } from "@calcom/lib/safeStringify";
import { SchedulingType } from "@calcom/prisma/enums";
import type { CredentialForCalendarService } from "@calcom/types/Credential";
import type { Logger } from "tslog";
import type { LuckyUserService, RoutingFormResponse } from "../../getLuckyUser";
import { ensureAvailableUsers } from "../../handleNewBooking/ensureAvailableUsers";
import type { getEventType } from "../../handleNewBooking/getEventType";
import type { getEventTypeResponse } from "../../handleNewBooking/getEventTypesFromDB";
import type { UsersWithDelegationCredentials } from "../../handleNewBooking/loadAndValidateUsers";
import type { BookingType } from "../../handleNewBooking/originalRescheduledBookingUtils";
import type { IsFixedAwareUser } from "../../handleNewBooking/types";
import {
  assertAllFixedHostsAvailable,
  assertRoundRobinHostsSelected,
  excludeUsersById,
  getHostsFromFirstRecurringBooking,
  getRecurringSlotsToCheck,
  isNonEmptyArray,
  isRoundRobinHostInGroup,
  partitionUsersByFixed,
} from "./hostSelectionHelpers";

type BookingEventType = Awaited<ReturnType<typeof getEventType>>;

type IsFixedAwareUserWithCredentials = Omit<IsFixedAwareUser, "credentials"> & {
  credentials: CredentialForCalendarService[];
};

type EventTypeWithUsers = Omit<getEventTypeResponse, "users"> & {
  users: IsFixedAwareUserWithCredentials[];
};

type RecurringDate = { start: string; end?: string };

type AvailabilityCheckContext = {
  eventTypeWithUsers: EventTypeWithUsers;
  timeZone: string;
  originalRescheduledBooking: BookingType;
  skipAvailabilityCheck: boolean;
  logger: Logger<unknown>;
};

export type HostSelectionTroubleshooterData = {
  luckyUsers?: number[];
  fixedUsers?: number[];
  luckyUserPool?: number[];
  luckyUsersFromFirstBooking?: number[];
};

type HostSelectionResult = {
  users: UsersWithDelegationCredentials;
  availableUsers: IsFixedAwareUser[];
  luckyUserResponse?: { luckyUsers: number[] };
  troubleshooterData: HostSelectionTroubleshooterData;
};

export type SelectBookingHostsParams = {
  eventType: BookingEventType;
  users: UsersWithDelegationCredentials;
  qualifiedRRUsers: UsersWithDelegationCredentials;
  additionalFallbackRRUsers: UsersWithDelegationCredentials;
  fixedUsers: UsersWithDelegationCredentials;
  isFirstSeat: boolean;
  recurringCount?: number;
  recurringBookingData: {
    allRecurringDates?: RecurringDate[];
    isFirstRecurringSlot?: boolean;
    numSlotsToCheckForAvailability?: number;
  };
  luckyUserIdsFromFirstBooking?: number[];
  startTime: string;
  endTime: string;
  timeZone: string;
  originalRescheduledBooking: BookingType;
  skipAvailabilityCheck: boolean;
  routingFormResponse: RoutingFormResponse | null;
  luckyUserService: Pick<LuckyUserService, "getLuckyUser">;
  logger: Logger<unknown>;
};

const shouldServeCache = false;

function checkUsersAvailability(
  ctx: AvailabilityCheckContext,
  users: IsFixedAwareUser[],
  slot: RecurringDate,
  originalRescheduledBooking: BookingType = ctx.originalRescheduledBooking
) {
  return ensureAvailableUsers(
    { ...ctx.eventTypeWithUsers, users },
    {
      dateFrom: dayjs(slot.start).tz(ctx.timeZone).format(),
      dateTo: dayjs(slot.end).tz(ctx.timeZone).format(),
      timeZone: ctx.timeZone,
      originalRescheduledBooking,
    },
    ctx.logger,
    shouldServeCache
  );
}

export async function ensureRecurringSlotsAvailable(
  ctx: AvailabilityCheckContext,
  schedulingType: SchedulingType | null,
  recurringSlots: RecurringDate[]
): Promise<void> {
  if (ctx.skipAvailabilityCheck) return;
  const isTeamEvent =
    schedulingType === SchedulingType.COLLECTIVE || schedulingType === SchedulingType.ROUND_ROBIN;
  const fixedUsers = isTeamEvent ? ctx.eventTypeWithUsers.users.filter((user) => user.isFixed) : [];

  for (const slot of recurringSlots) {
    if (!isTeamEvent) {
      await checkUsersAvailability(ctx, ctx.eventTypeWithUsers.users, slot);
      continue;
    }
    // each fixed user must be available
    for (const fixedUser of fixedUsers) {
      await checkUsersAvailability(ctx, [fixedUser], slot, ctx.originalRescheduledBooking ?? null);
    }
  }
}

async function getAvailableUsersOrSkip(
  ctx: AvailabilityCheckContext,
  users: IsFixedAwareUser[],
  slot: RecurringDate
): Promise<IsFixedAwareUser[]> {
  if (ctx.skipAvailabilityCheck) return users;
  return checkUsersAvailability(ctx, users, slot);
}

export async function findAvailableUsersWithFallback({
  ctx,
  qualifiedRRUsers,
  additionalFallbackRRUsers,
  fixedUsers,
  slot,
}: {
  ctx: AvailabilityCheckContext;
  qualifiedRRUsers: UsersWithDelegationCredentials;
  additionalFallbackRRUsers: UsersWithDelegationCredentials;
  fixedUsers: UsersWithDelegationCredentials;
  slot: RecurringDate;
}): Promise<IsFixedAwareUser[]> {
  try {
    return await getAvailableUsersOrSkip(
      ctx,
      [...qualifiedRRUsers, ...fixedUsers] as IsFixedAwareUser[],
      slot
    );
  } catch {
    if (!additionalFallbackRRUsers.length) {
      ctx.logger.debug(
        "Qualified users not available, no fallback users",
        safeStringify({
          qualifiedRRUsers: qualifiedRRUsers.map((user) => user.id),
        })
      );
      throw new Error(ErrorCode.NoAvailableUsersFound);
    }
    ctx.logger.debug(
      "Qualified users not available, check for fallback users",
      safeStringify({
        qualifiedRRUsers: qualifiedRRUsers.map((user) => user.id),
        additionalFallbackRRUsers: additionalFallbackRRUsers.map((user) => user.id),
      })
    );
    // can happen when contact owner not available for 2 weeks or fairness would block at least 2 weeks
    // use fallback instead
    return getAvailableUsersOrSkip(
      ctx,
      [...additionalFallbackRRUsers, ...fixedUsers] as IsFixedAwareUser[],
      slot
    );
  }
}

type LuckyUserSearch = {
  ctx: AvailabilityCheckContext;
  eventType: BookingEventType;
  users: UsersWithDelegationCredentials;
  routingFormResponse: RoutingFormResponse | null;
  luckyUserService: Pick<LuckyUserService, "getLuckyUser">;
  startTime: string;
  // set for the first slot of a recurring round robin booking: the lucky user must be free for these slots too
  recurringSlots: RecurringDate[] | null;
};

async function pickLuckyUser(
  search: LuckyUserSearch,
  groupId: string,
  freeUsers: [IsFixedAwareUser, ...IsFixedAwareUser[]]
) {
  const { ctx, eventType } = search;
  const userIdsSet = new Set(search.users.map((user) => user.id));
  const firstUserOrgId = await getOrgIdFromMemberOrTeamId({
    memberId: ctx.eventTypeWithUsers.users[0].id ?? null,
    teamId: eventType.teamId,
  });
  return search.luckyUserService.getLuckyUser({
    // find a lucky user that is not already in the luckyUsers array
    availableUsers: freeUsers,
    // only hosts from the same group
    allRRHosts: (
      await enrichHostsWithDelegationCredentials({
        orgId: firstUserOrgId ?? null,
        hosts: ctx.eventTypeWithUsers.hosts,
      })
    ).filter((host) => isRoundRobinHostInGroup(host, userIdsSet, groupId)),
    eventType,
    routingFormResponse: search.routingFormResponse,
    meetingStartTime: new Date(search.startTime),
  });
}

async function isAvailableForRecurringSlots(
  search: LuckyUserSearch,
  luckyUser: IsFixedAwareUser
): Promise<boolean> {
  const { ctx, recurringSlots } = search;
  if (!recurringSlots || ctx.skipAvailabilityCheck) return true;
  try {
    for (const slot of recurringSlots) {
      await checkUsersAvailability(ctx, [luckyUser], slot);
    }
    return true;
  } catch {
    return false;
  }
}

async function findLuckyUserForGroup(
  search: LuckyUserSearch,
  groupId: string,
  luckyUserPool: IsFixedAwareUser[],
  luckyUsers: UsersWithDelegationCredentials,
  notAvailableLuckyUsers: UsersWithDelegationCredentials
): Promise<IsFixedAwareUser | null> {
  while (luckyUserPool.length > 0) {
    const freeUsers = excludeUsersById(luckyUserPool, luckyUsers.concat(notAvailableLuckyUsers));
    // no more freeUsers after subtracting notAvailableLuckyUsers from luckyUsers :(
    if (!isNonEmptyArray(freeUsers)) return null;

    const newLuckyUser = await pickLuckyUser(search, groupId, freeUsers);
    if (!newLuckyUser) return null; // prevent infinite loop

    if (await isAvailableForRecurringSlots(search, newLuckyUser)) return newLuckyUser;

    notAvailableLuckyUsers.push(newLuckyUser);
    search.ctx.logger.info(
      `Round robin host ${newLuckyUser.name} not available for first two slots. Trying to find another host.`
    );
  }
  return null;
}

export async function selectLuckyUsers(
  search: LuckyUserSearch,
  luckyUserPools: Record<string, IsFixedAwareUser[]>
): Promise<UsersWithDelegationCredentials> {
  const luckyUsers: UsersWithDelegationCredentials = [];
  const notAvailableLuckyUsers: UsersWithDelegationCredentials = [];
  // loop through all non-fixed hosts and get the lucky users
  // This logic doesn't run when contactOwner is used because in that case, luckUsers.length === 1
  for (const [groupId, luckyUserPool] of Object.entries(luckyUserPools)) {
    const luckyUser = await findLuckyUserForGroup(
      search,
      groupId,
      luckyUserPool,
      luckyUsers,
      notAvailableLuckyUsers
    );
    if (luckyUser) luckyUsers.push(luckyUser);
  }
  return luckyUsers;
}

function getRoundRobinRecurringSlots(params: SelectBookingHostsParams): RecurringDate[] | null {
  const { allRecurringDates, isFirstRecurringSlot, numSlotsToCheckForAvailability } =
    params.recurringBookingData;
  if (
    isFirstRecurringSlot &&
    params.eventType.schedulingType === SchedulingType.ROUND_ROBIN &&
    numSlotsToCheckForAvailability &&
    allRecurringDates
  ) {
    return getRecurringSlotsToCheck(allRecurringDates, numSlotsToCheckForAvailability);
  }
  return null;
}

async function selectHostsForFirstSlot(
  params: SelectBookingHostsParams,
  ctx: AvailabilityCheckContext
): Promise<HostSelectionResult> {
  const { eventType, qualifiedRRUsers, additionalFallbackRRUsers } = params;
  const availableUsers = await findAvailableUsersWithFallback({
    ctx,
    qualifiedRRUsers,
    additionalFallbackRRUsers,
    fixedUsers: params.fixedUsers,
    slot: { start: params.startTime, end: params.endTime },
  });

  const { fixedUserPool, nonFixedUsers } = partitionUsersByFixed(availableUsers);

  // Group non-fixed users by their group IDs
  const luckyUserPools = groupHostsByGroupId({
    hosts: nonFixedUsers,
    hostGroups: eventType.hostGroups,
  });

  ctx.logger.debug(
    "Computed available users",
    safeStringify({
      availableUsers: availableUsers.map((user) => user.id),
      luckyUserPools: Object.fromEntries(
        Object.entries(luckyUserPools).map(([groupId, users]) => [groupId, users.map((user) => user.id)])
      ),
    })
  );

  const luckyUsers = await selectLuckyUsers(
    {
      ctx,
      eventType,
      users: params.users,
      routingFormResponse: params.routingFormResponse,
      luckyUserService: params.luckyUserService,
      startTime: params.startTime,
      recurringSlots: getRoundRobinRecurringSlots(params),
    },
    luckyUserPools
  );

  // ALL fixed users must be available
  assertAllFixedHostsAvailable(fixedUserPool, params.users);
  // If there are RR hosts, we need to find a lucky user
  assertRoundRobinHostsSelected({
    roundRobinCandidateCount: [...qualifiedRRUsers, ...additionalFallbackRRUsers].length,
    luckyUserCount: luckyUsers.length,
    hosts: eventType.hosts,
    hostGroups: eventType.hostGroups,
  });

  const luckyUserIds = luckyUsers.map((u) => u.id);
  return {
    // Pushing fixed user before the luckyUser guarantees the (first) fixed user as the organizer.
    users: [...fixedUserPool, ...luckyUsers],
    availableUsers,
    luckyUserResponse: { luckyUsers: luckyUserIds },
    troubleshooterData: {
      luckyUsers: luckyUserIds,
      fixedUsers: fixedUserPool.map((u) => u.id),
      luckyUserPool: Object.values(luckyUserPools)
        .flat()
        .map((u) => u.id),
    },
  };
}

function selectHostsFromFirstRecurringBooking(
  params: SelectBookingHostsParams,
  eventTypeWithUsers: EventTypeWithUsers
): HostSelectionResult {
  // all recurring slots except the first one
  const { fixedHosts, luckyUsersFromFirstBooking } = getHostsFromFirstRecurringBooking(
    eventTypeWithUsers.users,
    params.luckyUserIdsFromFirstBooking
  );
  return {
    users: [...fixedHosts, ...luckyUsersFromFirstBooking],
    availableUsers: [],
    troubleshooterData: {
      luckyUsersFromFirstBooking: luckyUsersFromFirstBooking.map((u) => u.id),
      fixedUsers: fixedHosts.map((u) => u.id),
    },
  };
}

async function selectHostsForFirstSeat(params: SelectBookingHostsParams): Promise<HostSelectionResult> {
  const { eventType, recurringCount, recurringBookingData } = params;
  const { allRecurringDates, isFirstRecurringSlot, numSlotsToCheckForAvailability } = recurringBookingData;
  const eventTypeWithUsers: EventTypeWithUsers = {
    ...eventType,
    minimumRescheduleNotice: eventType.minimumRescheduleNotice ?? null,
    users: params.users as IsFixedAwareUserWithCredentials[],
    ...(eventType.recurringEvent && {
      recurringEvent: {
        ...eventType.recurringEvent,
        count: recurringCount || eventType.recurringEvent.count,
      },
    }),
  };
  const ctx: AvailabilityCheckContext = {
    eventTypeWithUsers,
    timeZone: params.timeZone,
    originalRescheduledBooking: params.originalRescheduledBooking,
    skipAvailabilityCheck: params.skipAvailabilityCheck,
    logger: params.logger,
  };

  if (allRecurringDates && isFirstRecurringSlot && numSlotsToCheckForAvailability) {
    await ensureRecurringSlotsAvailable(
      ctx,
      eventType.schedulingType,
      getRecurringSlotsToCheck(allRecurringDates, numSlotsToCheckForAvailability)
    );
  }

  if (!allRecurringDates || isFirstRecurringSlot) {
    return selectHostsForFirstSlot(params, ctx);
  }
  if (eventType.schedulingType === SchedulingType.ROUND_ROBIN) {
    return selectHostsFromFirstRecurringBooking(params, eventTypeWithUsers);
  }
  return { users: params.users, availableUsers: [], troubleshooterData: {} };
}

/**
 * Checks host availability and picks the hosts of the booking: all fixed hosts plus one
 * round robin ("lucky") host per host group. Only runs for the first seat of a time slot.
 */
export async function selectBookingHosts(params: SelectBookingHostsParams): Promise<HostSelectionResult> {
  const result = params.isFirstSeat
    ? await selectHostsForFirstSeat(params)
    : { users: params.users, availableUsers: [], troubleshooterData: {} };

  if (result.users.length === 0 && params.eventType.schedulingType === SchedulingType.ROUND_ROBIN) {
    params.logger.error(`No available users found for round robin event.`);
    throw new Error(ErrorCode.RoundRobinHostsUnavailableForBooking);
  }

  return result;
}
