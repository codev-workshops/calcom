import { DEFAULT_GROUP_ID } from "@calcom/lib/constants";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { describe, expect, it } from "vitest";

import {
  assertAllFixedHostsAvailable,
  assertRoundRobinHostsSelected,
  excludeUsersById,
  getHostsFromFirstRecurringBooking,
  getRecurringSlotsToCheck,
  getRequiredLuckyUserCount,
  isNonEmptyArray,
  isRoundRobinHostInGroup,
  partitionUsersByFixed,
  resolveOrganizerUser,
} from "./hostSelectionHelpers";

describe("hostSelectionHelpers", () => {
  const fixedA = { id: 1, email: "fixed-a@example.com", isFixed: true };
  const fixedB = { id: 2, email: "fixed-b@example.com", isFixed: true };
  const rrA = { id: 3, email: "rr-a@example.com", isFixed: false };
  const rrB = { id: 4, email: "rr-b@example.com", isFixed: false };

  describe("isNonEmptyArray", () => {
    it("returns false for an empty array and true otherwise", () => {
      expect(isNonEmptyArray([])).toBe(false);
      expect(isNonEmptyArray([1])).toBe(true);
    });
  });

  describe("getRecurringSlotsToCheck", () => {
    const dates = [
      { start: "2026-01-01T10:00:00Z", end: "2026-01-01T10:30:00Z" },
      { start: "2026-01-08T10:00:00Z", end: "2026-01-08T10:30:00Z" },
      { start: "2026-01-15T10:00:00Z", end: "2026-01-15T10:30:00Z" },
    ];

    it("returns only the first numSlotsToCheckForAvailability slots", () => {
      expect(getRecurringSlotsToCheck(dates, 2)).toEqual(dates.slice(0, 2));
    });

    it("returns every slot when fewer slots exist than requested", () => {
      expect(getRecurringSlotsToCheck(dates, 10)).toEqual(dates);
    });

    it("includes the slot at the rounded-up index for a fractional count", () => {
      expect(getRecurringSlotsToCheck(dates, 1.5)).toEqual(dates.slice(0, 2));
    });

    it("returns no slots for a zero or negative count", () => {
      expect(getRecurringSlotsToCheck(dates, 0)).toEqual([]);
      expect(getRecurringSlotsToCheck(dates, -1)).toEqual([]);
    });
  });

  describe("partitionUsersByFixed", () => {
    it("splits users into fixed and non-fixed pools, keeping order", () => {
      expect(partitionUsersByFixed([rrA, fixedA, rrB, fixedB])).toEqual({
        fixedUserPool: [fixedA, fixedB],
        nonFixedUsers: [rrA, rrB],
      });
    });
  });

  describe("excludeUsersById", () => {
    it("removes users whose id is in the excluded list", () => {
      expect(excludeUsersById([rrA, rrB, fixedA], [{ id: rrB.id }])).toEqual([rrA, fixedA]);
    });

    it("returns all users when nothing is excluded", () => {
      expect(excludeUsersById([rrA, rrB], [])).toEqual([rrA, rrB]);
    });
  });

  describe("isRoundRobinHostInGroup", () => {
    const userIds = new Set([3, 4]);

    it("accepts a non-fixed host of the same group whose user is a candidate", () => {
      expect(isRoundRobinHostInGroup({ isFixed: false, groupId: "g1", user: { id: 3 } }, userIds, "g1")).toBe(
        true
      );
    });

    it("rejects fixed hosts", () => {
      expect(isRoundRobinHostInGroup({ isFixed: true, groupId: "g1", user: { id: 3 } }, userIds, "g1")).toBe(
        false
      );
    });

    it("rejects hosts whose user is not a candidate", () => {
      expect(isRoundRobinHostInGroup({ isFixed: false, groupId: "g1", user: { id: 9 } }, userIds, "g1")).toBe(
        false
      );
    });

    it("rejects hosts from another group", () => {
      expect(isRoundRobinHostInGroup({ isFixed: false, groupId: "g2", user: { id: 3 } }, userIds, "g1")).toBe(
        false
      );
    });

    it("matches ungrouped hosts only to the default group", () => {
      const host = { isFixed: false, groupId: null, user: { id: 4 } };
      expect(isRoundRobinHostInGroup(host, userIds, DEFAULT_GROUP_ID)).toBe(true);
      expect(isRoundRobinHostInGroup(host, userIds, "g1")).toBe(false);
    });
  });

  describe("getRequiredLuckyUserCount", () => {
    it("returns 1 when there are no host groups", () => {
      expect(getRequiredLuckyUserCount([{ isFixed: false }, { isFixed: false }])).toBe(1);
    });

    it("returns 1 when there are no round robin hosts", () => {
      expect(getRequiredLuckyUserCount([{ isFixed: true }], [{ id: "g1" }])).toBe(1);
    });

    it("counts only host groups that contain round robin hosts", () => {
      expect(
        getRequiredLuckyUserCount(
          [
            { isFixed: false, groupId: "g1" },
            { isFixed: false, groupId: "g2" },
            { isFixed: true, groupId: "g3" },
          ],
          [{ id: "g1" }, { id: "g2" }, { id: "g3" }]
        )
      ).toBe(2);
    });
  });

  describe("assertAllFixedHostsAvailable", () => {
    it("passes when every fixed candidate is available", () => {
      expect(() => assertAllFixedHostsAvailable([fixedA, fixedB], [fixedA, fixedB, rrA])).not.toThrow();
    });

    it("throws FixedHostsUnavailableForBooking when a fixed host is missing", () => {
      expect(() => assertAllFixedHostsAvailable([fixedA], [fixedA, fixedB, rrA])).toThrow(
        ErrorCode.FixedHostsUnavailableForBooking
      );
    });
  });

  describe("assertRoundRobinHostsSelected", () => {
    const hosts = [
      { isFixed: false, groupId: "g1" },
      { isFixed: false, groupId: "g2" },
    ];
    const hostGroups = [{ id: "g1" }, { id: "g2" }];

    it("passes when one lucky user per non-empty group was selected", () => {
      expect(() =>
        assertRoundRobinHostsSelected({ roundRobinCandidateCount: 2, luckyUserCount: 2, hosts, hostGroups })
      ).not.toThrow();
    });

    it("throws RoundRobinHostsUnavailableForBooking when a group has no lucky user", () => {
      expect(() =>
        assertRoundRobinHostsSelected({ roundRobinCandidateCount: 2, luckyUserCount: 1, hosts, hostGroups })
      ).toThrow(ErrorCode.RoundRobinHostsUnavailableForBooking);
    });

    it("passes when there are no round robin candidates", () => {
      expect(() =>
        assertRoundRobinHostsSelected({ roundRobinCandidateCount: 0, luckyUserCount: 0, hosts, hostGroups })
      ).not.toThrow();
    });
  });

  describe("getHostsFromFirstRecurringBooking", () => {
    it("returns fixed hosts and the lucky users of the first booking", () => {
      expect(getHostsFromFirstRecurringBooking([fixedA, rrA, rrB], [rrB.id])).toEqual({
        fixedHosts: [fixedA],
        luckyUsersFromFirstBooking: [rrB],
      });
    });

    it("never matches a lucky user id of 0, like the original find check", () => {
      const zeroIdUser = { id: 0, email: "zero@example.com", isFixed: false };
      expect(getHostsFromFirstRecurringBooking([zeroIdUser, rrA], [0]).luckyUsersFromFirstBooking).toEqual(
        []
      );
    });

    it("returns no lucky users when none were passed", () => {
      expect(getHostsFromFirstRecurringBooking([fixedA, rrA], undefined)).toEqual({
        fixedHosts: [fixedA],
        luckyUsersFromFirstBooking: [],
      });
    });
  });

  describe("resolveOrganizerUser", () => {
    it("returns the first user when no team member is requested", () => {
      expect(resolveOrganizerUser([rrA, rrB], undefined)).toBe(rrA);
    });

    it("returns the requested team member", () => {
      expect(resolveOrganizerUser([rrA, rrB], rrB.email)).toBe(rrB);
    });

    it("falls back to the first user when the requested team member is not a host", () => {
      expect(resolveOrganizerUser([rrA, rrB], "someone@example.com")).toBe(rrA);
    });
  });
});
