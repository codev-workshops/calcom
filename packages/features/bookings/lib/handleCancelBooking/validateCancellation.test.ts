import { HttpError } from "@calcom/lib/http-error";
import { BookingStatus } from "@calcom/prisma/enums";
import { describe, expect, it } from "vitest";

import type { BookingToDelete } from "../getBookingToDelete";
import { assertBookingCanBeCancelled, isHostCancellationMissingReason } from "./validateCancellation";

const host = { id: 1, email: "host@example.com" };
const baseRequest = { skipCancellationReasonValidation: false };

const buildBooking = (overrides: Record<string, unknown> = {}) =>
  ({
    status: BookingStatus.ACCEPTED,
    userId: 1,
    user: { email: "host@example.com" },
    eventType: null,
    endTime: new Date(Date.now() + 60 * 60 * 1000),
    ...overrides,
  }) as unknown as BookingToDelete;

const expectHttpError = (fn: () => void, statusCode: number, message: string) => {
  try {
    fn();
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ statusCode, message });
  }
};

describe("isHostCancellationMissingReason", () => {
  it("is true when the host cancels without a reason", () => {
    expect(isHostCancellationMissingReason(host, { ...baseRequest, userId: 1 })).toBe(true);
    expect(isHostCancellationMissingReason(host, { ...baseRequest, cancelledBy: host.email })).toBe(true);
    expect(
      isHostCancellationMissingReason(host, { ...baseRequest, userId: 1, cancellationReason: "  " })
    ).toBe(true);
  });

  it("is false when a reason is given, the canceller is not the host, validation is skipped or it is a platform request", () => {
    expect(
      isHostCancellationMissingReason(host, { ...baseRequest, userId: 1, cancellationReason: "sick" })
    ).toBe(false);
    expect(isHostCancellationMissingReason(host, { ...baseRequest, userId: 2 })).toBe(false);
    expect(isHostCancellationMissingReason(host, { userId: 1, skipCancellationReasonValidation: true })).toBe(
      false
    );
    expect(
      isHostCancellationMissingReason(host, { ...baseRequest, userId: 1, platformClientId: "client" })
    ).toBe(false);
  });
});

describe("assertBookingCanBeCancelled", () => {
  it("passes for a valid booking", () => {
    expect(() => assertBookingCanBeCancelled(buildBooking(), { ...baseRequest, userId: 2 })).not.toThrow();
  });

  it("rejects an already cancelled booking", () => {
    expectHttpError(
      () => assertBookingCanBeCancelled(buildBooking({ status: BookingStatus.CANCELLED }), baseRequest),
      400,
      "This booking has already been cancelled."
    );
  });

  it("rejects a booking without user", () => {
    expectHttpError(
      () => assertBookingCanBeCancelled(buildBooking({ user: null }), baseRequest),
      400,
      "User not found"
    );
  });

  it("rejects when the event type disables cancelling", () => {
    expectHttpError(
      () =>
        assertBookingCanBeCancelled(buildBooking({ eventType: { disableCancelling: true } }), baseRequest),
      400,
      "This event type does not allow cancellations"
    );
  });

  it("requires a reason from the host", () => {
    expectHttpError(
      () => assertBookingCanBeCancelled(buildBooking(), { ...baseRequest, userId: 1 }),
      400,
      "Cancellation reason is required when you are the host"
    );
  });

  it("rejects a booking that has already ended", () => {
    expectHttpError(
      () => assertBookingCanBeCancelled(buildBooking({ endTime: new Date(Date.now() - 1000) }), baseRequest),
      400,
      "Cannot cancel a booking that has already ended"
    );
  });
});
