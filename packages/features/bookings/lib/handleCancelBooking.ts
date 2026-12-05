import type { PrismaClient } from "@calcom/prisma/client";
import type { EventTypeMetadata } from "@calcom/prisma/zod-utils";
import { bookingCancelInput } from "@calcom/prisma/zod-utils";
import type { z } from "zod";

import type {
  CancelBookingMeta,
  CancelRegularBookingData,
  HandleCancelBookingResponse,
} from "./dto/BookingCancel";
import { getBookingToDelete } from "./getBookingToDelete";
import { buildCancellationEvent } from "./handleCancelBooking/buildCancellationEvent";
import { cancelBookingRecords } from "./handleCancelBooking/cancelBookingRecords";
import {
  addCancellationInternalNote,
  cleanupScheduledTasksForBookings,
} from "./handleCancelBooking/cleanupCancelledBookings";
import { deleteCancelledBookingIntegrations } from "./handleCancelBooking/deleteCancelledBookingIntegrations";
import { getCancellationWebhooks } from "./handleCancelBooking/getCancellationWebhooks";
import {
  sendCancellationEmails,
  sendCancellationWebhooks,
  sendCancellationWorkflowReminders,
} from "./handleCancelBooking/sendCancellationNotifications";
import {
  assertBookingCanBeCancelled,
  assertCanCancelSeatedBooking,
} from "./handleCancelBooking/validateCancellation";
import cancelAttendeeSeat from "./handleSeats/cancel/cancelAttendeeSeat";
import type { IBookingCancelService } from "./interfaces/IBookingCancelService";

type PlatformParams = {
  platformClientId?: string;
  platformRescheduleUrl?: string;
  platformCancelUrl?: string;
  platformBookingUrl?: string;
  arePlatformEmailsEnabled?: boolean;
};

export type BookingToDelete = Awaited<ReturnType<typeof getBookingToDelete>>;

export type CancelBookingInput = {
  userId?: number;
  userUuid?: string;
  bookingData: z.infer<typeof bookingCancelInput>;
} & PlatformParams;

async function handler(input: CancelBookingInput) {
  const body = input.bookingData;
  const {
    id,
    uid,
    allRemainingBookings,
    cancellationReason,
    seatReferenceUid,
    cancelledBy,
    cancelSubsequentBookings,
    internalNote,
    skipCancellationReasonValidation = false,
  } = bookingCancelInput.parse(body);
  const bookingToDelete = await getBookingToDelete(id, uid);
  const { userId, platformClientId, arePlatformEmailsEnabled } = input;

  assertBookingCanBeCancelled(bookingToDelete, {
    userId,
    cancelledBy,
    cancellationReason,
    platformClientId,
    skipCancellationReasonValidation,
  });
  await assertCanCancelSeatedBooking({ booking: bookingToDelete, userId, seatReferenceUid });

  const { teamId, eventTypeInfo, webhooks } = await getCancellationWebhooks(
    bookingToDelete,
    platformClientId
  );

  const { evt, bookerUrl } = await buildCancellationEvent({
    booking: bookingToDelete,
    teamId,
    allRemainingBookings,
    cancellationReason,
    platformClientId,
    platformRescheduleUrl: input.platformRescheduleUrl,
    platformCancelUrl: input.platformCancelUrl,
    platformBookingUrl: input.platformBookingUrl,
  });

  const dataForWebhooks = { evt, webhooks, eventTypeInfo };

  // If it's just an attendee of a booking then just remove them from that booking
  const result = await cancelAttendeeSeat(
    {
      seatReferenceUid: seatReferenceUid,
      bookingToDelete,
    },
    dataForWebhooks,
    bookingToDelete?.eventType?.metadata as EventTypeMetadata
  );
  if (result)
    return {
      success: true,
      onlyRemovedAttendee: true,
      bookingId: bookingToDelete.id,
      bookingUid: bookingToDelete.uid,
      message: "Attendee successfully removed.",
    } satisfies HandleCancelBookingResponse;

  await sendCancellationWebhooks({ booking: bookingToDelete, evt, webhooks, eventTypeInfo, cancelledBy });

  await sendCancellationWorkflowReminders({ booking: bookingToDelete, evt, bookerUrl });

  const updatedBookings = await cancelBookingRecords({
    booking: bookingToDelete,
    evt,
    id,
    uid,
    teamId,
    userId,
    allRemainingBookings,
    cancelSubsequentBookings,
    cancellationReason,
    cancelledBy,
  });

  await deleteCancelledBookingIntegrations({ booking: bookingToDelete, evt, allRemainingBookings });

  await cleanupScheduledTasksForBookings(updatedBookings);

  await addCancellationInternalNote({ booking: bookingToDelete, internalNote, userId, teamId });

  await sendCancellationEmails({ booking: bookingToDelete, evt, platformClientId, arePlatformEmailsEnabled });

  return {
    success: true,
    message: "Booking successfully cancelled.",
    onlyRemovedAttendee: false,
    bookingId: bookingToDelete.id,
    bookingUid: bookingToDelete.uid,
  } satisfies HandleCancelBookingResponse;
}

type BookingCancelServiceDependencies = {
  prismaClient: PrismaClient;
};
/**
 * Takes care of cancelling bookings. This includes regular bookings, recurring bookings, seated bookings, etc.
 * Handles both individual booking cancellations and bulk cancellations for recurring events.
 */
export class BookingCancelService implements IBookingCancelService {
  constructor(private readonly deps: BookingCancelServiceDependencies) {}

  async cancelBooking(input: { bookingData: CancelRegularBookingData; bookingMeta?: CancelBookingMeta }) {
    const cancelBookingInput: CancelBookingInput = {
      bookingData: input.bookingData,
      ...(input.bookingMeta || {}),
    };
    // TODO: Deps to be passed to it later when we stop exporting handler
    return handler(cancelBookingInput);
  }
}

export default handler;
