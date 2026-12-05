import { BookingStatus, SchedulingType } from "@calcom/prisma/enums";
import { describe, expect, it, vi } from "vitest";

import { narrowRoundRobinUsersForExistingSeat, resolveSeatedBookingState } from "./resolveSeatedBookingHosts";

describe("resolveSeatedBookingHosts", () => {
  const fixedHost = { id: 1, email: "fixed@example.com", isFixed: true };
  const rrHostA = { id: 2, email: "rr-a@example.com", isFixed: false };
  const rrHostB = { id: 3, email: "rr-b@example.com", isFixed: false };
  const allUsers = [fixedHost, rrHostA, rrHostB];

  describe("narrowRoundRobinUsersForExistingSeat", () => {
    it("keeps fixed hosts and original non-fixed organizer host", () => {
      const result = narrowRoundRobinUsersForExistingSeat(allUsers, {
        userId: 3,
        attendees: [{ email: "booker@example.com" }],
      });

      expect(result).toEqual([fixedHost, rrHostB]);
    });

    it("falls back to non-fixed host found in attendees when booking organizer is a fixed host", () => {
      const result = narrowRoundRobinUsersForExistingSeat(allUsers, {
        userId: 1,
        attendees: [{ email: "booker@example.com" }, { email: "rr-a@example.com" }],
      });

      expect(result).toEqual([fixedHost, rrHostA]);
    });

    it("returns only fixed hosts when no matching non-fixed host exists", () => {
      const result = narrowRoundRobinUsersForExistingSeat(allUsers, {
        userId: 999,
        attendees: [{ email: "booker@example.com" }],
      });

      expect(result).toEqual([fixedHost]);
    });
  });

  describe("resolveSeatedBookingState", () => {
    it("returns isFirstSeat=true without querying when seatsPerTimeSlot is null", async () => {
      const findFirst = vi.fn();
      const result = await resolveSeatedBookingState({
        seatsPerTimeSlot: null,
        eventTypeId: 10,
        schedulingType: SchedulingType.ROUND_ROBIN,
        bookingStart: "2026-05-01T10:00:00.000Z",
        users: allUsers,
        prismaClient: {
          booking: { findFirst } as unknown as Parameters<
            typeof resolveSeatedBookingState
          >[0]["prismaClient"]["booking"],
        },
      });

      expect(result).toEqual({ isFirstSeat: true, users: allUsers });
      expect(findFirst).not.toHaveBeenCalled();
    });

    it("returns isFirstSeat=true when no accepted booking exists for the slot", async () => {
      const findFirst = vi.fn().mockResolvedValue(null);
      const result = await resolveSeatedBookingState({
        seatsPerTimeSlot: 5,
        eventTypeId: 10,
        schedulingType: SchedulingType.ROUND_ROBIN,
        bookingStart: "2026-05-01T10:00:00.000Z",
        users: allUsers,
        prismaClient: {
          booking: { findFirst } as unknown as Parameters<
            typeof resolveSeatedBookingState
          >[0]["prismaClient"]["booking"],
        },
      });

      expect(findFirst).toHaveBeenCalledWith({
        where: {
          eventTypeId: 10,
          startTime: new Date("2026-05-01T10:00:00Z"),
          status: BookingStatus.ACCEPTED,
        },
        select: {
          userId: true,
          attendees: { select: { email: true } },
        },
      });
      expect(result).toEqual({ isFirstSeat: true, users: allUsers });
    });

    it("narrows users for existing round-robin seated booking", async () => {
      const findFirst = vi.fn().mockResolvedValue({
        userId: 2,
        attendees: [{ email: "booker@example.com" }],
      });

      const result = await resolveSeatedBookingState({
        seatsPerTimeSlot: 5,
        eventTypeId: 10,
        schedulingType: SchedulingType.ROUND_ROBIN,
        bookingStart: "2026-05-01T10:00:00.000Z",
        users: allUsers,
        prismaClient: {
          booking: { findFirst } as unknown as Parameters<
            typeof resolveSeatedBookingState
          >[0]["prismaClient"]["booking"],
        },
      });

      expect(result).toEqual({
        isFirstSeat: false,
        users: [fixedHost, rrHostA],
      });
    });

    it("keeps users unchanged for existing non-round-robin seated booking", async () => {
      const findFirst = vi.fn().mockResolvedValue({
        userId: 1,
        attendees: [{ email: "booker@example.com" }],
      });

      const result = await resolveSeatedBookingState({
        seatsPerTimeSlot: 5,
        eventTypeId: 10,
        schedulingType: SchedulingType.COLLECTIVE,
        bookingStart: "2026-05-01T10:00:00.000Z",
        users: allUsers,
        prismaClient: {
          booking: { findFirst } as unknown as Parameters<
            typeof resolveSeatedBookingState
          >[0]["prismaClient"]["booking"],
        },
      });

      expect(result).toEqual({
        isFirstSeat: false,
        users: allUsers,
      });
    });
  });
});
