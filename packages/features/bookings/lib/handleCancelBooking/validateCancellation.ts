import { PrismaOrgMembershipRepository } from "@calcom/features/membership/repositories/PrismaOrgMembershipRepository";
import { HttpError } from "@calcom/lib/http-error";
import { BookingStatus } from "@calcom/prisma/enums";

import type { BookingToDelete } from "../getBookingToDelete";

export type BookingToCancel = BookingToDelete & {
  userId: number;
  user: NonNullable<BookingToDelete["user"]>;
};

type CancellationRequest = {
  userId?: number;
  cancelledBy?: string;
  cancellationReason?: string;
  platformClientId?: string;
  skipCancellationReasonValidation: boolean;
};

export function isHostCancellationMissingReason(
  bookingHost: { id: number; email: string },
  request: CancellationRequest
): boolean {
  if (request.platformClientId || request.cancellationReason?.trim()) return false;
  const isCancellationUserHost =
    bookingHost.id == request.userId || bookingHost.email === request.cancelledBy;
  return isCancellationUserHost && !request.skipCancellationReasonValidation;
}

/**
 * Important: We prevent cancelling an already cancelled booking.
 * A booking could have been CANCELLED due to a reschedule,
 * in which case we simply update the existing calendar event and meeting.
 * We want to avoid deleting them by a subsequent cancellation attempt.
 */
export function assertBookingCanBeCancelled(
  booking: BookingToDelete,
  request: CancellationRequest
): asserts booking is BookingToCancel {
  if (booking.status === BookingStatus.CANCELLED) {
    throw new HttpError({
      statusCode: 400,
      message: "This booking has already been cancelled.",
    });
  }

  if (!booking.userId || !booking.user) {
    throw new HttpError({ statusCode: 400, message: "User not found" });
  }

  if (booking.eventType?.disableCancelling) {
    throw new HttpError({
      statusCode: 400,
      message: "This event type does not allow cancellations",
    });
  }

  if (isHostCancellationMissingReason({ id: booking.userId, email: booking.user.email }, request)) {
    throw new HttpError({
      statusCode: 400,
      message: "Cancellation reason is required when you are the host",
    });
  }

  if (booking.endTime && new Date() > new Date(booking.endTime)) {
    throw new HttpError({
      statusCode: 400,
      message: "Cannot cancel a booking that has already ended",
    });
  }
}

// If the booking is a seated event and there is no seatReferenceUid we should validate that logged in user is host
export async function assertCanCancelSeatedBooking({
  booking,
  userId,
  seatReferenceUid,
}: {
  booking: BookingToCancel;
  userId?: number;
  seatReferenceUid?: string;
}) {
  if (!booking.eventType?.seatsPerTimeSlot || seatReferenceUid) return;

  const userIsHost = booking.eventType.hosts.find((host) => {
    if (host.user.id === userId) return true;
  });

  const userIsOwnerOfEventType = booking.eventType.owner?.id === userId;

  const userIsOrgAdminOfBookingUser =
    userId &&
    (await PrismaOrgMembershipRepository.isLoggedInUserOrgAdminOfBookingHost(userId, booking.userId));

  if (!userIsHost && !userIsOwnerOfEventType && !userIsOrgAdminOfBookingUser) {
    throw new HttpError({
      statusCode: 401,
      message: "User not a host of this event or an admin of the booking user",
    });
  }
}
