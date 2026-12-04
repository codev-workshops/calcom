import { HttpError } from "@calcom/lib/http-error";
import { SchedulingType } from "@calcom/prisma/enums";
import { describe, expect, it, vi } from "vitest";

import {
  assertValidEventTypeForBooking,
  getEventTimeZone,
  isTeamSchedulingType,
  loadRoutingFormResponse,
  resolveContactOwnerEmail,
  resolveDynamicUserList,
} from "./validateEventType";

describe("validateEventType", () => {
  describe("resolveDynamicUserList", () => {
    it("returns array input directly", () => {
      expect(resolveDynamicUserList(["alice", "bob"])).toEqual(["alice", "bob"]);
    });

    it("splits plus-delimited username string", () => {
      expect(resolveDynamicUserList("alice+bob")).toEqual(["alice", "bob"]);
    });

    it("handles single username string", () => {
      expect(resolveDynamicUserList("alice")).toEqual(["alice"]);
    });
  });

  describe("assertValidEventTypeForBooking", () => {
    it("throws 404 when eventType is null or undefined", () => {
      expect(() => assertValidEventTypeForBooking(null)).toThrow(
        new HttpError({ statusCode: 404, message: "event_type_not_found" })
      );
      expect(() => assertValidEventTypeForBooking(undefined)).toThrow(
        new HttpError({ statusCode: 404, message: "event_type_not_found" })
      );
    });

    it("throws 400 when both seatsPerTimeSlot and recurringEvent are set", () => {
      expect(() =>
        assertValidEventTypeForBooking({
          seatsPerTimeSlot: 5,
          recurringEvent: { freq: 2, count: 3, interval: 1 },
        })
      ).toThrow(new HttpError({ statusCode: 400, message: "recurring_event_seats_error" }));
    });

    it("does not throw for valid seated or recurring event types", () => {
      expect(() =>
        assertValidEventTypeForBooking({ seatsPerTimeSlot: 5, recurringEvent: null })
      ).not.toThrow();
      expect(() =>
        assertValidEventTypeForBooking({ seatsPerTimeSlot: null, recurringEvent: { count: 3 } })
      ).not.toThrow();
    });
  });

  describe("isTeamSchedulingType", () => {
    it("returns true for COLLECTIVE and ROUND_ROBIN", () => {
      expect(isTeamSchedulingType(SchedulingType.COLLECTIVE)).toBe(true);
      expect(isTeamSchedulingType(SchedulingType.ROUND_ROBIN)).toBe(true);
    });

    it("returns false for MANAGED, null, or undefined", () => {
      expect(isTeamSchedulingType(SchedulingType.MANAGED)).toBe(false);
      expect(isTeamSchedulingType(null)).toBe(false);
      expect(isTeamSchedulingType(undefined)).toBe(false);
    });
  });

  describe("getEventTimeZone", () => {
    it("prefers eventType schedule timezone over user default schedule timezone", () => {
      expect(
        getEventTimeZone({
          userId: 1,
          schedule: { timeZone: "America/New_York" },
          users: [
            {
              id: 1,
              defaultScheduleId: 10,
              schedules: [{ id: 10, timeZone: "Europe/London" }],
            },
          ],
        })
      ).toBe("America/New_York");
    });

    it("falls back to owner user default schedule timezone when eventType schedule has none", () => {
      expect(
        getEventTimeZone({
          userId: 1,
          schedule: null,
          users: [
            {
              id: 1,
              defaultScheduleId: 10,
              schedules: [
                { id: 9, timeZone: "Asia/Tokyo" },
                { id: 10, timeZone: "Europe/London" },
              ],
            },
          ],
        })
      ).toBe("Europe/London");
    });

    it("returns undefined when neither schedule has a timezone", () => {
      expect(
        getEventTimeZone({
          userId: 2,
          schedule: null,
          users: [{ id: 1, defaultScheduleId: 10, schedules: [{ id: 10, timeZone: "Europe/London" }] }],
        })
      ).toBeUndefined();
    });
  });

  describe("resolveContactOwnerEmail", () => {
    it("returns contactOwnerEmail when not ignored", () => {
      expect(
        resolveContactOwnerEmail({
          teamMemberEmail: "owner@example.com",
          skipContactOwner: false,
          rescheduleUid: null,
          routedTeamMemberIds: null,
        })
      ).toEqual({
        contactOwnerFromReq: "owner@example.com",
        contactOwnerEmail: "owner@example.com",
      });
    });

    it("nulls contactOwnerEmail when skipContactOwner is true while keeping contactOwnerFromReq", () => {
      expect(
        resolveContactOwnerEmail({
          teamMemberEmail: "owner@example.com",
          skipContactOwner: true,
          rescheduleUid: null,
          routedTeamMemberIds: [1, 2],
        })
      ).toEqual({
        contactOwnerFromReq: "owner@example.com",
        contactOwnerEmail: null,
      });
    });
  });

  describe("loadRoutingFormResponse", () => {
    it("returns null when routedTeamMemberIds is absent", async () => {
      const findUnique = vi.fn();
      const result = await loadRoutingFormResponse({
        routedTeamMemberIds: null,
        routingFormResponseId: undefined,
        prismaClient: {
          app_RoutingForms_FormResponse: { findUnique } as unknown as Parameters<
            typeof loadRoutingFormResponse
          >[0]["prismaClient"]["app_RoutingForms_FormResponse"],
        },
      });

      expect(result).toBeNull();
      expect(findUnique).not.toHaveBeenCalled();
    });

    it("throws 400 when routedTeamMemberIds is set but routingFormResponseId is undefined", async () => {
      const findUnique = vi.fn();
      await expect(
        loadRoutingFormResponse({
          routedTeamMemberIds: [1],
          routingFormResponseId: undefined,
          prismaClient: {
            app_RoutingForms_FormResponse: { findUnique } as unknown as Parameters<
              typeof loadRoutingFormResponse
            >[0]["prismaClient"]["app_RoutingForms_FormResponse"],
          },
        })
      ).rejects.toEqual(new HttpError({ statusCode: 400, message: "Missing routingFormResponseId" }));
      expect(findUnique).not.toHaveBeenCalled();
    });

    it("queries routing form response when routingFormResponseId is 0 (dry run)", async () => {
      const mockResponse = { response: {}, form: { routes: [], fields: [] }, chosenRouteId: "r1" };
      const findUnique = vi.fn().mockResolvedValue(mockResponse);

      const result = await loadRoutingFormResponse({
        routedTeamMemberIds: [1],
        routingFormResponseId: 0,
        prismaClient: {
          app_RoutingForms_FormResponse: { findUnique } as unknown as Parameters<
            typeof loadRoutingFormResponse
          >[0]["prismaClient"]["app_RoutingForms_FormResponse"],
        },
      });

      expect(result).toBe(mockResponse);
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: 0 },
        select: {
          response: true,
          form: {
            select: {
              routes: true,
              fields: true,
            },
          },
          chosenRouteId: true,
        },
      });
    });
  });
});
