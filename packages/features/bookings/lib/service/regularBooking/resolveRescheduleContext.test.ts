import { HttpError } from "@calcom/lib/http-error";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSeatedBooking } from "../../handleNewBooking/getSeatedBooking";
import { getOriginalRescheduledBooking } from "../../handleNewBooking/originalRescheduledBookingUtils";
import { isWithinMinimumRescheduleNotice } from "../../reschedule/isWithinMinimumRescheduleNotice";
import {
  isNormalOrFirstRecurringBooking,
  resolveRescheduleBookingContext,
  validateRescheduleRestrictions,
} from "./resolveRescheduleContext";

vi.mock("../../handleNewBooking/getSeatedBooking", () => ({
  getSeatedBooking: vi.fn(),
}));

vi.mock("../../handleNewBooking/originalRescheduledBookingUtils", () => ({
  getOriginalRescheduledBooking: vi.fn(),
}));

vi.mock("../../reschedule/isWithinMinimumRescheduleNotice", () => ({
  isWithinMinimumRescheduleNotice: vi.fn(),
}));

describe("resolveRescheduleContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("isNormalOrFirstRecurringBooking", () => {
    it("returns true for non-recurring bookings", () => {
      expect(isNormalOrFirstRecurringBooking(undefined, undefined)).toBe(true);
      expect(isNormalOrFirstRecurringBooking(null, false)).toBe(true);
    });

    it("returns true only for the first slot when recurring dates are present", () => {
      expect(isNormalOrFirstRecurringBooking([{ start: "a", end: "b" }], true)).toBe(true);
      expect(isNormalOrFirstRecurringBooking([{ start: "a", end: "b" }], false)).toBe(false);
      expect(isNormalOrFirstRecurringBooking([{ start: "a", end: "b" }], undefined)).toBe(false);
    });
  });

  describe("resolveRescheduleBookingContext", () => {
    it("returns nulls when rescheduleUid is not provided", async () => {
      const result = await resolveRescheduleBookingContext({
        rescheduleUid: undefined,
        hasSeatsPerTimeSlot: false,
      });

      expect(result).toEqual({
        bookingSeat: null,
        rescheduleUid: undefined,
        originalRescheduledBooking: null,
      });
      expect(getSeatedBooking).not.toHaveBeenCalled();
      expect(getOriginalRescheduledBooking).not.toHaveBeenCalled();
    });

    it("resolves booking uid via seat when bookingSeat exists", async () => {
      const mockSeat = { booking: { uid: "parent-booking-uid" } };
      const mockOriginal = { id: 42, uid: "parent-booking-uid" };
      vi.mocked(getSeatedBooking).mockResolvedValue(mockSeat as Awaited<ReturnType<typeof getSeatedBooking>>);
      vi.mocked(getOriginalRescheduledBooking).mockResolvedValue(
        mockOriginal as Awaited<ReturnType<typeof getOriginalRescheduledBooking>>
      );

      const result = await resolveRescheduleBookingContext({
        rescheduleUid: "seat-ref-uid",
        hasSeatsPerTimeSlot: true,
      });

      expect(getSeatedBooking).toHaveBeenCalledWith("seat-ref-uid");
      expect(getOriginalRescheduledBooking).toHaveBeenCalledWith("parent-booking-uid", true);
      expect(result).toEqual({
        bookingSeat: mockSeat,
        rescheduleUid: "parent-booking-uid",
        originalRescheduledBooking: mockOriginal,
      });
    });

    it("falls back to request rescheduleUid when no seat is found", async () => {
      const mockOriginal = { id: 7, uid: "booking-uid" };
      vi.mocked(getSeatedBooking).mockResolvedValue(null);
      vi.mocked(getOriginalRescheduledBooking).mockResolvedValue(
        mockOriginal as Awaited<ReturnType<typeof getOriginalRescheduledBooking>>
      );

      const result = await resolveRescheduleBookingContext({
        rescheduleUid: "booking-uid",
        hasSeatsPerTimeSlot: false,
      });

      expect(getOriginalRescheduledBooking).toHaveBeenCalledWith("booking-uid", false);
      expect(result.rescheduleUid).toBe("booking-uid");
      expect(result.originalRescheduledBooking).toBe(mockOriginal);
    });
  });

  describe("validateRescheduleRestrictions", () => {
    it("skips validation when rescheduleUid or eventType is missing", async () => {
      await validateRescheduleRestrictions({
        rescheduleUid: null,
        userId: null,
        eventType: { seatsPerTimeSlot: null, minimumRescheduleNotice: 60 },
      });
      await validateRescheduleRestrictions({
        rescheduleUid: "uid-1",
        userId: null,
        eventType: null,
      });

      expect(getSeatedBooking).not.toHaveBeenCalled();
    });

    it("throws 403 when non-organizer reschedules within minimum notice", async () => {
      vi.mocked(getSeatedBooking).mockResolvedValue(null);
      vi.mocked(getOriginalRescheduledBooking).mockResolvedValue({
        userId: 100,
        startTime: new Date("2026-05-01T10:00:00Z"),
        eventType: { minimumRescheduleNotice: 60 },
      } as Awaited<ReturnType<typeof getOriginalRescheduledBooking>>);
      vi.mocked(isWithinMinimumRescheduleNotice).mockReturnValue(true);

      await expect(
        validateRescheduleRestrictions({
          rescheduleUid: "uid-1",
          userId: 200,
          eventType: { seatsPerTimeSlot: null, minimumRescheduleNotice: 60 },
        })
      ).rejects.toEqual(
        new HttpError({
          statusCode: 403,
          message: "Rescheduling is not allowed within the minimum notice period before the event",
        })
      );
    });

    it("allows organizer to reschedule even within minimum notice", async () => {
      vi.mocked(getSeatedBooking).mockResolvedValue(null);
      vi.mocked(getOriginalRescheduledBooking).mockResolvedValue({
        userId: 100,
        startTime: new Date("2026-05-01T10:00:00Z"),
        eventType: { minimumRescheduleNotice: 60 },
      } as Awaited<ReturnType<typeof getOriginalRescheduledBooking>>);
      vi.mocked(isWithinMinimumRescheduleNotice).mockReturnValue(true);

      await expect(
        validateRescheduleRestrictions({
          rescheduleUid: "uid-1",
          userId: 100,
          eventType: { seatsPerTimeSlot: null, minimumRescheduleNotice: 60 },
        })
      ).resolves.toBeUndefined();
    });

    it("swallows non-HttpError errors during early lookup", async () => {
      vi.mocked(getSeatedBooking).mockResolvedValue(null);
      vi.mocked(getOriginalRescheduledBooking).mockRejectedValue(new Error("not found"));

      await expect(
        validateRescheduleRestrictions({
          rescheduleUid: "missing-uid",
          userId: null,
          eventType: { seatsPerTimeSlot: null, minimumRescheduleNotice: 60 },
        })
      ).resolves.toBeUndefined();
    });
  });
});
