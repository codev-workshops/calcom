import { processPaymentRefund } from "@calcom/features/bookings/lib/payment/processPaymentRefund";
import { BookingStatus } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { beforeEach, describe, expect, it, vi } from "vitest";
import prismock from "../../../../../tests/libs/__mocks__/prisma";

import {
  cancelBookingRecords,
  getCancellationPaymentAction,
  shouldCancelRecurringSeries,
} from "./cancelBookingRecords";

vi.mock("@calcom/features/bookings/lib/payment/processPaymentRefund", () => ({
  processPaymentRefund: vi.fn(),
}));

import type { BookingToCancel } from "./validateCancellation";

const build = (recurringEvent: unknown, recurringEventId: string | null) =>
  ({ eventType: { recurringEvent }, recurringEventId }) as unknown as BookingToCancel;

describe("shouldCancelRecurringSeries", () => {
  const recurring = { freq: 2, count: 3, interval: 1 };

  it("is true for a recurring booking when cancelling remaining or subsequent bookings", () => {
    expect(shouldCancelRecurringSeries(build(recurring, "r1"), { allRemainingBookings: true })).toBe(true);
    expect(shouldCancelRecurringSeries(build(recurring, "r1"), { cancelSubsequentBookings: true })).toBe(
      true
    );
  });

  it("is false otherwise", () => {
    expect(shouldCancelRecurringSeries(build(recurring, "r1"), {})).toBe(false);
    expect(shouldCancelRecurringSeries(build(null, "r1"), { allRemainingBookings: true })).toBe(false);
    expect(shouldCancelRecurringSeries(build(recurring, null), { allRemainingBookings: true })).toBe(false);
  });
});

describe("getCancellationPaymentAction", () => {
  it("refunds ON_BOOKING payments first", () => {
    expect(getCancellationPaymentAction([{ paymentOption: "HOLD" }, { paymentOption: "ON_BOOKING" }])).toBe(
      "REFUND"
    );
  });

  it("charges the no-show fee for HOLD payments", () => {
    expect(getCancellationPaymentAction([{ paymentOption: "HOLD" }])).toBe("NO_SHOW_FEE");
  });

  it("does nothing without relevant payments", () => {
    expect(getCancellationPaymentAction([])).toBeNull();
    expect(getCancellationPaymentAction([{ paymentOption: null }])).toBeNull();
  });
});

describe("cancelBookingRecords", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const recurringEvent = { freq: 2, count: 4, interval: 1 };
  const evt = { iCalSequence: 3 } as unknown as CalendarEvent;

  const createBooking = (uid: string, offsetDays: number, recurringEventId: string | null) =>
    prismock.booking.create({
      data: {
        uid,
        title: uid,
        status: BookingStatus.ACCEPTED,
        startTime: new Date(Date.now() + offsetDays * DAY),
        endTime: new Date(Date.now() + offsetDays * DAY + 30 * 60 * 1000),
        recurringEventId,
      },
    });

  const statusOf = async (uid: string) =>
    (await prismock.booking.findUniqueOrThrow({ where: { uid }, select: { status: true } })).status;

  const findFixture = (uid: string) =>
    prismock.booking.findUniqueOrThrow({
      where: { uid },
      select: { uid: true, startTime: true, recurringEventId: true },
    });

  const toBookingToCancel = (booking: { uid: string; startTime: Date; recurringEventId: string | null }) =>
    ({
      ...booking,
      eventType: { recurringEvent },
      payment: [],
    }) as unknown as BookingToCancel;

  beforeEach(async () => {
    await createBooking("past", -1, "r1");
    await createBooking("next", 1, "r1");
    await createBooking("later", 2, "r1");
    await createBooking("other-series", 1, "r2");
  });

  it("cancels every remaining occurrence of the series when allRemainingBookings is set", async () => {
    const next = await findFixture("next");
    const result = await cancelBookingRecords({
      booking: toBookingToCancel(next),
      evt,
      teamId: null,
      allRemainingBookings: true,
      cancellationReason: "reason",
      cancelledBy: "host@example.com",
    });

    expect(await statusOf("past")).toBe(BookingStatus.ACCEPTED);
    expect(await statusOf("next")).toBe(BookingStatus.CANCELLED);
    expect(await statusOf("later")).toBe(BookingStatus.CANCELLED);
    expect(await statusOf("other-series")).toBe(BookingStatus.ACCEPTED);
    expect(result.map((booking) => booking.uid).sort()).toEqual(["later", "next"]);
  });

  it("cancels only the selected and later occurrences when cancelSubsequentBookings is set", async () => {
    const later = await findFixture("later");
    const result = await cancelBookingRecords({
      booking: toBookingToCancel(later),
      evt,
      teamId: null,
      cancelSubsequentBookings: true,
    });

    expect(await statusOf("next")).toBe(BookingStatus.ACCEPTED);
    expect(await statusOf("later")).toBe(BookingStatus.CANCELLED);
    // All future occurrences of the series are returned for scheduled-task cleanup, as before the refactor
    expect(result.map((booking) => booking.uid).sort()).toEqual(["later", "next"]);
  });

  it("cancels only the given booking and refunds ON_BOOKING payments otherwise", async () => {
    const next = await findFixture("next");
    const booking = {
      ...toBookingToCancel(next),
      payment: [{ paymentOption: "ON_BOOKING" }],
    } as BookingToCancel;
    const result = await cancelBookingRecords({ booking, evt, uid: "next", teamId: 5 });

    expect(await statusOf("next")).toBe(BookingStatus.CANCELLED);
    expect(await statusOf("later")).toBe(BookingStatus.ACCEPTED);
    expect(result.map((cancelled) => cancelled.uid)).toEqual(["next"]);
    expect(processPaymentRefund).toHaveBeenCalledWith({ booking, teamId: 5 });
  });
});
