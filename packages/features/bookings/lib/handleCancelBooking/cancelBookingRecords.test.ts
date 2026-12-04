import { describe, expect, it } from "vitest";

import { getCancellationPaymentAction, shouldCancelRecurringSeries } from "./cancelBookingRecords";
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
