import { describe, expect, it } from "vitest";

import { isBookingInRecurringSeries } from "./deleteCancelledBookingIntegrations";
import type { BookingToCancel } from "./validateCancellation";

const build = (recurringEvent: unknown, recurringEventId: string | null) =>
  ({ eventType: { recurringEvent }, recurringEventId }) as unknown as BookingToCancel;

describe("isBookingInRecurringSeries", () => {
  const recurring = { freq: 2, count: 3, interval: 1 };

  it("is true only when cancelling all remaining bookings of a recurring series", () => {
    expect(isBookingInRecurringSeries(build(recurring, "r1"), true)).toBe(true);
    expect(isBookingInRecurringSeries(build(recurring, "r1"), false)).toBe(false);
    expect(isBookingInRecurringSeries(build(null, "r1"), true)).toBe(false);
    expect(isBookingInRecurringSeries(build(recurring, null), true)).toBe(false);
  });
});
