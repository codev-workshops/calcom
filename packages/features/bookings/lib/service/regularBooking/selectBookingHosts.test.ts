import { ErrorCode } from "@calcom/lib/errorCodes";
import { SchedulingType } from "@calcom/prisma/enums";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type SelectBookingHostsParams, selectBookingHosts } from "./selectBookingHosts";

const { mockEnsureAvailableUsers, mockGetOrgId, mockEnrichHosts } = vi.hoisted(() => ({
  mockEnsureAvailableUsers: vi.fn(),
  mockGetOrgId: vi.fn(),
  mockEnrichHosts: vi.fn(),
}));

vi.mock("../../handleNewBooking/ensureAvailableUsers", () => ({
  ensureAvailableUsers: mockEnsureAvailableUsers,
}));

vi.mock("@calcom/lib/getOrgIdFromMemberOrTeamId", () => ({
  default: mockGetOrgId,
}));

vi.mock("@calcom/app-store/delegationCredential", () => ({
  enrichHostsWithDelegationCredentials: mockEnrichHosts,
}));

type TestUser = { id: number; email: string; name: string; isFixed: boolean; groupId?: string | null };

const fixedHost: TestUser = { id: 1, email: "fixed@example.com", name: "Fixed", isFixed: true };
const rrA: TestUser = { id: 2, email: "rr-a@example.com", name: "RR A", isFixed: false };
const rrB: TestUser = { id: 3, email: "rr-b@example.com", name: "RR B", isFixed: false };
const fallback: TestUser = { id: 4, email: "fallback@example.com", name: "Fallback", isFixed: false };

const hostOf = (user: TestUser) => ({ isFixed: user.isFixed, groupId: user.groupId ?? null, user });

function makeLogger() {
  return { debug: vi.fn(), info: vi.fn(), error: vi.fn() };
}

function buildParams(overrides: Partial<Record<keyof SelectBookingHostsParams, unknown>> = {}) {
  const users = [rrA, rrB, fixedHost];
  const params = {
    eventType: {
      id: 10,
      teamId: 5,
      schedulingType: SchedulingType.ROUND_ROBIN,
      hosts: users.map(hostOf),
      hostGroups: [],
      recurringEvent: null,
      minimumRescheduleNotice: null,
    },
    users,
    qualifiedRRUsers: [rrA, rrB],
    additionalFallbackRRUsers: [],
    fixedUsers: [fixedHost],
    isFirstSeat: true,
    recurringBookingData: {},
    startTime: "2026-05-01T10:00:00.000Z",
    endTime: "2026-05-01T10:30:00.000Z",
    timeZone: "UTC",
    originalRescheduledBooking: null,
    skipAvailabilityCheck: false,
    routingFormResponse: null,
    luckyUserService: { getLuckyUser: vi.fn(async ({ availableUsers }) => availableUsers[0]) },
    logger: makeLogger(),
    ...overrides,
  };
  return params as unknown as SelectBookingHostsParams & {
    luckyUserService: { getLuckyUser: ReturnType<typeof vi.fn> };
    logger: ReturnType<typeof makeLogger>;
  };
}

describe("selectBookingHosts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetOrgId.mockResolvedValue(null);
    mockEnrichHosts.mockImplementation(async ({ hosts }) => hosts);
    mockEnsureAvailableUsers.mockImplementation(async (eventType) => eventType.users);
  });

  it("returns users unchanged when this is not the first seat", async () => {
    const params = buildParams({ isFirstSeat: false });
    const result = await selectBookingHosts(params);

    expect(result).toEqual({ users: params.users, availableUsers: [], troubleshooterData: {} });
    expect(mockEnsureAvailableUsers).not.toHaveBeenCalled();
  });

  it("puts fixed hosts first and picks one lucky round robin host", async () => {
    const params = buildParams();
    const result = await selectBookingHosts(params);

    expect(mockEnsureAvailableUsers).toHaveBeenCalledTimes(1);
    expect(mockEnsureAvailableUsers.mock.calls[0][0].users).toEqual([rrA, rrB, fixedHost]);
    expect(mockEnsureAvailableUsers.mock.calls[0][1]).toMatchObject({
      dateFrom: "2026-05-01T10:00:00Z",
      dateTo: "2026-05-01T10:30:00Z",
      timeZone: "UTC",
    });
    expect(result.users).toEqual([fixedHost, rrA]);
    expect(result.availableUsers).toEqual([rrA, rrB, fixedHost]);
    expect(result.luckyUserResponse).toEqual({ luckyUsers: [rrA.id] });
    expect(result.troubleshooterData).toEqual({
      luckyUsers: [rrA.id],
      fixedUsers: [fixedHost.id],
      luckyUserPool: [rrA.id, rrB.id],
    });
    const luckyUserCall = params.luckyUserService.getLuckyUser.mock.calls[0][0];
    expect(luckyUserCall.availableUsers).toEqual([rrA, rrB]);
    expect(luckyUserCall.allRRHosts.map((host: { user: TestUser }) => host.user.id)).toEqual([
      rrA.id,
      rrB.id,
    ]);
    expect(luckyUserCall.meetingStartTime).toEqual(new Date("2026-05-01T10:00:00.000Z"));
  });

  it("skips availability checks when skipAvailabilityCheck is set", async () => {
    const result = await selectBookingHosts(buildParams({ skipAvailabilityCheck: true }));

    expect(mockEnsureAvailableUsers).not.toHaveBeenCalled();
    expect(result.users).toEqual([fixedHost, rrA]);
  });

  it("falls back to additional fallback users when qualified users are unavailable", async () => {
    mockEnsureAvailableUsers.mockRejectedValueOnce(new Error("unavailable"));
    const params = buildParams({
      additionalFallbackRRUsers: [fallback],
      users: [rrA, rrB, fallback, fixedHost],
    });
    const result = await selectBookingHosts(params);

    expect(mockEnsureAvailableUsers.mock.calls[1][0].users).toEqual([fallback, fixedHost]);
    expect(params.logger.debug).toHaveBeenCalledWith(
      "Qualified users not available, check for fallback users",
      expect.any(String)
    );
    expect(result.users).toEqual([fixedHost, fallback]);
  });

  it("throws NoAvailableUsersFound when qualified users are unavailable and there is no fallback", async () => {
    mockEnsureAvailableUsers.mockRejectedValueOnce(new Error("unavailable"));
    await expect(selectBookingHosts(buildParams())).rejects.toThrow(ErrorCode.NoAvailableUsersFound);
  });

  it("throws FixedHostsUnavailableForBooking when a fixed host is not available", async () => {
    mockEnsureAvailableUsers.mockResolvedValueOnce([rrA, rrB]);
    await expect(selectBookingHosts(buildParams())).rejects.toThrow(
      ErrorCode.FixedHostsUnavailableForBooking
    );
  });

  it("throws RoundRobinHostsUnavailableForBooking when no lucky user can be picked", async () => {
    const params = buildParams();
    params.luckyUserService.getLuckyUser.mockResolvedValue(null);
    await expect(selectBookingHosts(params)).rejects.toThrow(ErrorCode.RoundRobinHostsUnavailableForBooking);
  });

  it("tries the next lucky user when the first is busy in later recurring slots", async () => {
    const recurringBookingData = {
      allRecurringDates: [
        { start: "2026-05-01T10:00:00.000Z", end: "2026-05-01T10:30:00.000Z" },
        { start: "2026-05-08T10:00:00.000Z", end: "2026-05-08T10:30:00.000Z" },
      ],
      isFirstRecurringSlot: true,
      numSlotsToCheckForAvailability: 2,
    };
    mockEnsureAvailableUsers.mockImplementation(async (eventType, input) => {
      const isOnlyRrA = eventType.users.length === 1 && eventType.users[0].id === rrA.id;
      if (isOnlyRrA && input.dateFrom === "2026-05-08T10:00:00Z") throw new Error("busy");
      return eventType.users;
    });
    const params = buildParams({ recurringBookingData });
    const result = await selectBookingHosts(params);

    const rrAChecks = mockEnsureAvailableUsers.mock.calls.filter(
      ([eventType]) => eventType.users.length === 1 && eventType.users[0].id === rrA.id
    );
    expect(rrAChecks.map(([, input]) => input.dateFrom)).toEqual([
      "2026-05-01T10:00:00Z",
      "2026-05-08T10:00:00Z",
    ]);

    expect(params.luckyUserService.getLuckyUser).toHaveBeenCalledTimes(2);
    expect(params.luckyUserService.getLuckyUser.mock.calls[1][0].availableUsers).toEqual([rrB]);
    expect(params.logger.info).toHaveBeenCalledWith(
      "Round robin host RR A not available for first two slots. Trying to find another host."
    );
    expect(result.users).toEqual([fixedHost, rrB]);
  });

  it("checks every fixed host for each recurring slot of a team event", async () => {
    const recurringBookingData = {
      allRecurringDates: [
        { start: "2026-05-01T10:00:00.000Z", end: "2026-05-01T10:30:00.000Z" },
        { start: "2026-05-08T10:00:00.000Z", end: "2026-05-08T10:30:00.000Z" },
        { start: "2026-05-15T10:00:00.000Z", end: "2026-05-15T10:30:00.000Z" },
      ],
      isFirstRecurringSlot: true,
      numSlotsToCheckForAvailability: 2,
    };
    const params = buildParams({
      recurringBookingData,
      eventType: { ...buildParams().eventType, schedulingType: SchedulingType.COLLECTIVE },
      qualifiedRRUsers: [],
      users: [fixedHost],
      fixedUsers: [fixedHost],
    });
    await selectBookingHosts(params);

    const fixedOnlyCalls = mockEnsureAvailableUsers.mock.calls.filter(
      ([eventType]) => eventType.users.length === 1 && eventType.users[0].id === fixedHost.id
    );
    expect(fixedOnlyCalls.map(([, input]) => input.dateFrom)).toEqual([
      "2026-05-01T10:00:00Z",
      "2026-05-08T10:00:00Z",
      "2026-05-01T10:00:00Z",
    ]);
  });

  it("reuses the fixed hosts and lucky users of the first booking for later recurring slots", async () => {
    const params = buildParams({
      recurringBookingData: {
        allRecurringDates: [{ start: "2026-05-08T10:00:00.000Z", end: "2026-05-08T10:30:00.000Z" }],
        isFirstRecurringSlot: false,
      },
      luckyUserIdsFromFirstBooking: [rrB.id],
    });
    const result = await selectBookingHosts(params);

    expect(mockEnsureAvailableUsers).not.toHaveBeenCalled();
    expect(result).toEqual({
      users: [fixedHost, rrB],
      availableUsers: [],
      troubleshooterData: { luckyUsersFromFirstBooking: [rrB.id], fixedUsers: [fixedHost.id] },
    });
  });

  it("throws RoundRobinHostsUnavailableForBooking when a round robin event ends with no users", async () => {
    const params = buildParams({ isFirstSeat: false, users: [] });
    await expect(selectBookingHosts(params)).rejects.toThrow(ErrorCode.RoundRobinHostsUnavailableForBooking);
    expect(params.logger.error).toHaveBeenCalledWith("No available users found for round robin event.");
  });
});
