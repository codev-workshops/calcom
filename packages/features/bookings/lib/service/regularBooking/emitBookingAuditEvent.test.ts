import { BookingStatus } from "@calcom/prisma/enums";
import { describe, expect, it, vi } from "vitest";

import {
  type BookingAuditEventParams,
  buildBookingCreatedPayload,
  emitBookingAuditEvent,
} from "./emitBookingAuditEvent";

const booking = {
  id: 1,
  uid: "uid-1",
  startTime: new Date("2026-05-01T10:00:00.000Z"),
  endTime: new Date("2026-05-01T10:30:00.000Z"),
  status: BookingStatus.ACCEPTED,
  userId: 2,
};

function buildParams(overrides: Partial<BookingAuditEventParams> = {}) {
  const bookingEventHandler = { onBookingCreated: vi.fn(), onBookingRescheduled: vi.fn() };
  const params = {
    booking,
    organizerUserId: 2,
    hashedLink: null,
    isDryRun: false,
    organizationId: 3,
    bookingEventHandler,
    originalRescheduledBooking: null,
    bookerEmail: "booker@example.com",
    bookerName: "Booker",
    ...overrides,
  } as unknown as BookingAuditEventParams;
  return { params, bookingEventHandler };
}

describe("buildBookingCreatedPayload", () => {
  it("builds the audit payload from the booking", () => {
    expect(
      buildBookingCreatedPayload({
        booking,
        organizerUserId: 2,
        hashedLink: "link",
        isDryRun: true,
        organizationId: null,
      })
    ).toEqual({
      config: { isDryRun: true },
      bookingFormData: { hashedLink: "link" },
      booking: { ...booking, user: { id: 2 } },
      organizationId: null,
    });
  });
});

describe("emitBookingAuditEvent", () => {
  it("records a booking created event for new bookings", async () => {
    const { params, bookingEventHandler } = buildParams();
    await emitBookingAuditEvent(params);
    expect(bookingEventHandler.onBookingRescheduled).not.toHaveBeenCalled();
    expect(bookingEventHandler.onBookingCreated).toHaveBeenCalledWith({
      payload: expect.objectContaining({ organizationId: 3 }),
      actor: expect.objectContaining({ email: "booker@example.com", name: "Booker" }),
      auditData: {
        startTime: booking.startTime.getTime(),
        endTime: booking.endTime.getTime(),
        status: BookingStatus.ACCEPTED,
      },
      source: "WEBAPP",
      operationId: null,
    });
  });

  it("records a booking rescheduled event when rescheduling", async () => {
    const originalRescheduledBooking = {
      uid: "old-uid",
      startTime: new Date("2026-04-01T10:00:00.000Z"),
      endTime: new Date("2026-04-01T10:30:00.000Z"),
    };
    const { params, bookingEventHandler } = buildParams({ originalRescheduledBooking });
    await emitBookingAuditEvent(params);
    expect(bookingEventHandler.onBookingCreated).not.toHaveBeenCalled();
    const call = bookingEventHandler.onBookingRescheduled.mock.calls[0][0];
    expect(call.payload.oldBooking).toEqual(originalRescheduledBooking);
    expect(call.auditData).toEqual({
      startTime: { old: "2026-04-01T10:00:00.000Z", new: "2026-05-01T10:00:00.000Z" },
      endTime: { old: "2026-04-01T10:30:00.000Z", new: "2026-05-01T10:30:00.000Z" },
      rescheduledToUid: { old: null, new: "uid-1" },
    });
    expect(call.source).toBe("WEBAPP");
  });
});
