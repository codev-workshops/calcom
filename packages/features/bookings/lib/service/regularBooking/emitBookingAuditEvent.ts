import { makeGuestActor } from "@calcom/features/booking-audit/lib/makeActor";
import type { BookingEventHandlerService } from "@calcom/features/bookings/lib/onBookingEvents/BookingEventHandlerService";
import type { BookingRescheduledPayload } from "@calcom/features/bookings/lib/onBookingEvents/types.d";
import type { BookingStatus } from "@calcom/prisma/enums";

type AuditBooking = {
  id: number;
  uid: string;
  startTime: Date;
  endTime: Date;
  status: BookingStatus;
  userId: number | null;
};

export function buildBookingCreatedPayload({
  booking,
  organizerUserId,
  hashedLink,
  isDryRun,
  organizationId,
}: {
  booking: AuditBooking;
  organizerUserId: number;
  hashedLink: string | null;
  isDryRun: boolean;
  organizationId: number | null;
}) {
  return {
    config: {
      isDryRun,
    },
    bookingFormData: {
      hashedLink,
    },
    booking: {
      id: booking.id,
      uid: booking.uid,
      startTime: booking.startTime,
      endTime: booking.endTime,
      status: booking.status,
      userId: booking.userId,
      user: {
        id: organizerUserId,
      },
    },
    organizationId,
  };
}

export type BookingAuditEventParams = Parameters<typeof buildBookingCreatedPayload>[0] & {
  bookingEventHandler: BookingEventHandlerService;
  originalRescheduledBooking: { uid: string; startTime: Date; endTime: Date } | null;
  bookerEmail: string;
  bookerName: string;
};

/** Records the booking-created or booking-rescheduled audit event for a guest booker. */
export async function emitBookingAuditEvent({
  bookingEventHandler,
  originalRescheduledBooking,
  bookerEmail,
  bookerName,
  ...payloadParams
}: BookingAuditEventParams) {
  const bookingCreatedPayload = buildBookingCreatedPayload(payloadParams);
  // TODO: Identify action source correctly
  const actionSource = "WEBAPP";
  // TODO: We need to check session in booking flow and accordingly create USER actor if applicable.
  const auditActor = makeGuestActor({ email: bookerEmail, name: bookerName });

  if (originalRescheduledBooking) {
    const bookingRescheduledPayload: BookingRescheduledPayload = {
      ...bookingCreatedPayload,
      oldBooking: {
        uid: originalRescheduledBooking.uid,
        startTime: originalRescheduledBooking.startTime,
        endTime: originalRescheduledBooking.endTime,
      },
    };
    await bookingEventHandler.onBookingRescheduled({
      payload: bookingRescheduledPayload,
      actor: auditActor,
      auditData: {
        startTime: {
          old: bookingRescheduledPayload.oldBooking?.startTime.toISOString() ?? null,
          new: bookingRescheduledPayload.booking.startTime.toISOString(),
        },
        endTime: {
          old: bookingRescheduledPayload.oldBooking?.endTime.toISOString() ?? null,
          new: bookingRescheduledPayload.booking.endTime.toISOString(),
        },
        rescheduledToUid: {
          old: null,
          new: bookingRescheduledPayload.booking.uid,
        },
      },
      source: actionSource,
      operationId: null,
    });
    return;
  }
  await bookingEventHandler.onBookingCreated({
    payload: bookingCreatedPayload,
    actor: auditActor,
    auditData: {
      startTime: bookingCreatedPayload.booking.startTime.getTime(),
      endTime: bookingCreatedPayload.booking.endTime.getTime(),
      status: bookingCreatedPayload.booking.status,
    },
    source: actionSource,
    operationId: null,
  });
}
