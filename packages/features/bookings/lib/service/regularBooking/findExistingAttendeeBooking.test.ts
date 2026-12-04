import { SchedulingType } from "@calcom/prisma/enums";
import { describe, expect, it, vi } from "vitest";

import type { BookingRepository } from "../../../repositories/BookingRepository";
import {
  buildExistingBookingResponse,
  findExistingAttendeeBookingResponse,
  shouldCheckExistingAttendeeBooking,
} from "./findExistingAttendeeBooking";

describe("findExistingAttendeeBooking", () => {
  describe("shouldCheckExistingAttendeeBooking", () => {
    it("returns true for unconfirmed bookings when non-owner is booking/rescheduling", () => {
      expect(
        shouldCheckExistingAttendeeBooking({
          isConfirmedByDefault: false,
          userReschedulingIsOwner: false,
          schedulingType: null,
        })
      ).toBe(true);
    });

    it("returns true for ROUND_ROBIN even when confirmed by default", () => {
      expect(
        shouldCheckExistingAttendeeBooking({
          isConfirmedByDefault: true,
          userReschedulingIsOwner: true,
          schedulingType: SchedulingType.ROUND_ROBIN,
        })
      ).toBe(true);
    });

    it("returns false for confirmed non-round-robin bookings", () => {
      expect(
        shouldCheckExistingAttendeeBooking({
          isConfirmedByDefault: true,
          userReschedulingIsOwner: false,
          schedulingType: SchedulingType.COLLECTIVE,
        })
      ).toBe(false);
    });

    it("returns false when unconfirmed booking is rescheduled by owner", () => {
      expect(
        shouldCheckExistingAttendeeBooking({
          isConfirmedByDefault: false,
          userReschedulingIsOwner: true,
          schedulingType: null,
        })
      ).toBe(false);
    });
  });

  describe("buildExistingBookingResponse", () => {
    const baseBooking = {
      id: 1,
      uid: "booking-uid",
      userId: 42,
      paid: false,
      payment: [{ id: 99, uid: "pay-uid" }],
      user: { id: 42, name: "Host", email: "host@example.com" },
    };

    it("requires payment and returns first payment details when unpaid and price > 0", () => {
      const result = buildExistingBookingResponse({
        existingBooking: baseBooking,
        paymentPrice: 1000,
        isDryRun: false,
        troubleshooterData: { marker: true },
      });

      expect(result.user.email).toBeNull();
      expect(result.paymentRequired).toBe(true);
      expect(result.paymentId).toBe(99);
      expect(result.paymentUid).toBe("pay-uid");
      expect(result.luckyUsers).toEqual([42]);
      expect(result.seatReferenceUid).toBe("");
      expect("troubleshooterData" in result).toBe(false);
    });

    it("omits payment details when booking is already paid or has no payment records", () => {
      const paidResult = buildExistingBookingResponse({
        existingBooking: { ...baseBooking, paid: true },
        paymentPrice: 1000,
        isDryRun: false,
        troubleshooterData: {},
      });
      expect(paidResult.paymentRequired).toBe(false);
      expect(paidResult.paymentId).toBeUndefined();
      expect(paidResult.paymentUid).toBeUndefined();

      const noPaymentResult = buildExistingBookingResponse({
        existingBooking: { ...baseBooking, payment: [] },
        paymentPrice: 1000,
        isDryRun: false,
        troubleshooterData: {},
      });
      expect(noPaymentResult.paymentRequired).toBe(false);
    });

    it("includes troubleshooterData on dry run and empty luckyUsers when userId is null", () => {
      const troubleshooterData = { eventType: { id: 1, slug: "test" } };
      const result = buildExistingBookingResponse({
        existingBooking: { ...baseBooking, userId: null },
        paymentPrice: Number.NaN,
        isDryRun: true,
        troubleshooterData,
      });

      expect(result.luckyUsers).toEqual([]);
      expect(result.isDryRun).toBe(true);
      expect(result.troubleshooterData).toBe(troubleshooterData);
      expect(result.paymentRequired).toBe(false);
    });
  });

  describe("findExistingAttendeeBookingResponse", () => {
    it("returns null without querying repository when check is not applicable", async () => {
      const getValidBookingFromEventTypeForAttendee = vi.fn();
      const result = await findExistingAttendeeBookingResponse({
        bookingRepository: {
          getValidBookingFromEventTypeForAttendee,
        } as Pick<BookingRepository, "getValidBookingFromEventTypeForAttendee">,
        eventTypeId: 1,
        schedulingType: null,
        isConfirmedByDefault: true,
        userReschedulingIsOwner: false,
        paymentPrice: 0,
        bookerEmail: "booker@example.com",
        bookingStart: "2026-05-01T10:00:00.000Z",
        isDryRun: false,
        troubleshooterData: {},
      });

      expect(result).toBeNull();
      expect(getValidBookingFromEventTypeForAttendee).not.toHaveBeenCalled();
    });

    it("queries repository and formats booking when one exists", async () => {
      const existingBooking = {
        id: 10,
        uid: "existing-uid",
        userId: 5,
        paid: false,
        payment: [{ id: 12, uid: "pay-12" }],
        user: { id: 5, email: "host@example.com" },
      };
      const getValidBookingFromEventTypeForAttendee = vi.fn().mockResolvedValue(existingBooking);

      const result = await findExistingAttendeeBookingResponse({
        bookingRepository: {
          getValidBookingFromEventTypeForAttendee,
        } as unknown as Pick<BookingRepository, "getValidBookingFromEventTypeForAttendee">,
        eventTypeId: 1,
        schedulingType: SchedulingType.ROUND_ROBIN,
        isConfirmedByDefault: false,
        userReschedulingIsOwner: false,
        paymentPrice: 500,
        bookerEmail: "booker@example.com",
        bookerPhoneNumber: "+15551234567",
        bookingStart: "2026-05-01T10:00:00.000Z",
        isDryRun: false,
        troubleshooterData: {},
      });

      expect(getValidBookingFromEventTypeForAttendee).toHaveBeenCalledWith({
        eventTypeId: 1,
        bookerEmail: "booker@example.com",
        bookerPhoneNumber: "+15551234567",
        startTime: new Date("2026-05-01T10:00:00Z"),
        filterForUnconfirmed: true,
      });
      expect(result?.paymentRequired).toBe(true);
      expect(result?.user.email).toBeNull();
      expect(result?.luckyUsers).toEqual([5]);
    });
  });
});
