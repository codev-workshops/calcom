import { groupHostsByGroupId } from "@calcom/lib/bookings/hostGroupUtils";
import { DEFAULT_GROUP_ID } from "@calcom/lib/constants";
import { ErrorCode } from "@calcom/lib/errorCodes";

type RecurringDate = { start: string; end?: string };

export function isNonEmptyArray<T>(arr: T[]): arr is [T, ...T[]] {
  return arr.length > 0;
}

export function getRecurringSlotsToCheck<TSlot extends RecurringDate>(
  allRecurringDates: TSlot[],
  numSlotsToCheckForAvailability: number
): TSlot[] {
  const slotsToCheck: TSlot[] = [];
  for (let i = 0; i < allRecurringDates.length && i < numSlotsToCheckForAvailability; i++) {
    slotsToCheck.push(allRecurringDates[i]);
  }
  return slotsToCheck;
}

export function partitionUsersByFixed<TUser extends { isFixed: boolean }>(
  users: TUser[]
): { fixedUserPool: TUser[]; nonFixedUsers: TUser[] } {
  const fixedUserPool: TUser[] = [];
  const nonFixedUsers: TUser[] = [];
  for (const user of users) {
    if (user.isFixed) {
      fixedUserPool.push(user);
    } else {
      nonFixedUsers.push(user);
    }
  }
  return { fixedUserPool, nonFixedUsers };
}

export function excludeUsersById<TUser extends { id: number }>(
  users: TUser[],
  excludedUsers: { id: number }[]
): TUser[] {
  const excludedIds = new Set(excludedUsers.map((user) => user.id));
  return users.filter((user) => !excludedIds.has(user.id));
}

export function isRoundRobinHostInGroup(
  host: { isFixed: boolean; groupId?: string | null; user: { id: number } },
  userIds: Set<number>,
  groupId: string
): boolean {
  return (
    !host.isFixed &&
    userIds.has(host.user.id) &&
    (host.groupId === groupId || (!host.groupId && groupId === DEFAULT_GROUP_ID))
  );
}

export function getRequiredLuckyUserCount(
  hosts: { isFixed: boolean; groupId?: string | null }[],
  hostGroups?: { id: string }[]
): number {
  const roundRobinHosts = hosts.filter((host) => !host.isFixed);
  const hostsByGroup = groupHostsByGroupId({ hosts: roundRobinHosts, hostGroups });
  const nonEmptyGroupCount = Object.values(hostsByGroup).filter((groupHosts) => groupHosts.length > 0).length;
  return nonEmptyGroupCount || 1;
}

export function assertAllFixedHostsAvailable(
  availableFixedUsers: unknown[],
  candidateUsers: { isFixed?: boolean }[]
): void {
  if (availableFixedUsers.length !== candidateUsers.filter((user) => user.isFixed).length) {
    throw new Error(ErrorCode.FixedHostsUnavailableForBooking);
  }
}

export function assertRoundRobinHostsSelected({
  roundRobinCandidateCount,
  luckyUserCount,
  hosts,
  hostGroups,
}: {
  roundRobinCandidateCount: number;
  luckyUserCount: number;
  hosts: { isFixed: boolean; groupId?: string | null }[];
  hostGroups?: { id: string }[];
}): void {
  if (roundRobinCandidateCount > 0 && luckyUserCount !== getRequiredLuckyUserCount(hosts, hostGroups)) {
    throw new Error(ErrorCode.RoundRobinHostsUnavailableForBooking);
  }
}

export function getHostsFromFirstRecurringBooking<TUser extends { id: number; isFixed: boolean }>(
  users: TUser[],
  luckyUserIds: number[] | undefined
): { fixedHosts: TUser[]; luckyUsersFromFirstBooking: TUser[] } {
  // keeps the original `find` truthiness check (a lucky user id of 0 never matches)
  const luckyUsersFromFirstBooking = luckyUserIds
    ? users.filter((user) => luckyUserIds.find((luckyUserId) => luckyUserId === user.id))
    : [];
  const fixedHosts = users.filter((user) => user.isFixed);
  return { fixedHosts, luckyUsersFromFirstBooking };
}

export function resolveOrganizerUser<TUser extends { email: string }>(
  users: TUser[],
  teamMemberEmail: string | null | undefined
): TUser {
  return teamMemberEmail ? (users.find((user) => user.email === teamMemberEmail) ?? users[0]) : users[0];
}
