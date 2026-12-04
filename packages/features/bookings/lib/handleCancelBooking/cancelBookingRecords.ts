import { processNoShowFeeOnCancellation } from "@calcom/features/bookings/lib/payment/processNoShowFeeOnCancellation";
import { processPaymentRefund } from "@calcom/features/bookings/lib/payment/processPaymentRefund";
import logger from "@calcom/lib/logger";
import prisma from "@calcom/prisma";
import type { Prisma, WorkflowReminder } from "@calcom/prisma/client";
import { BookingStatus } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";

import type { BookingToCancel } from "./validateCancellation";

const log = logger.getSubLogger({ prefix: ["handleCancelBooking"] });

export type CancelledBooking = {
  id: number;
  uid: string;
  workflowReminders: WorkflowReminder[];
  references: {
    type: string;
    credentialId: number | null;
    uid: string;
    externalCalendarId: string | null;
  }[];
  startTime: Date;
  endTime: Date;
};

type CancelBookingRecordsInput = {
  booking: BookingToCancel;
  evt: CalendarEvent;
  id?: number;
  uid?: string;
  teamId?: number | null;
  userId?: number;
  allRemainingBookings?: boolean;
  cancelSubsequentBookings?: boolean;
  cancellationReason?: string;
  cancelledBy?: string;
};

const cancelledBookingSelect = {
  id: true,
  startTime: true,
  endTime: true,
  references: {
    select: {
      uid: true,
      type: true,
      externalCalendarId: true,
      credentialId: true,
    },
  },
  workflowReminders: true,
  uid: true,
} satisfies Prisma.BookingSelect;

export function shouldCancelRecurringSeries(
  booking: Pick<BookingToCancel, "eventType" | "recurringEventId">,
  {
    allRemainingBookings,
    cancelSubsequentBookings,
  }: { allRemainingBookings?: boolean; cancelSubsequentBookings?: boolean }
) {
  return !!(
    booking.eventType?.recurringEvent &&
    booking.recurringEventId &&
    (allRemainingBookings || cancelSubsequentBookings)
  );
}

export function getCancellationPaymentAction(payments: { paymentOption: string | null }[]) {
  if (payments.some((payment) => payment.paymentOption === "ON_BOOKING")) return "REFUND";
  if (payments.some((payment) => payment.paymentOption === "HOLD")) return "NO_SHOW_FEE";
  return null;
}

async function cancelRecurringSeries(input: CancelBookingRecordsInput & { recurringEventId: string }) {
  const { booking, recurringEventId } = input;
  const gte = input.cancelSubsequentBookings ? booking.startTime : new Date();
  // Proceed to mark as cancelled all remaining recurring events instances (greater than or equal to right now)
  await prisma.booking.updateMany({
    where: {
      recurringEventId,
      startTime: {
        gte,
      },
    },
    data: {
      status: BookingStatus.CANCELLED,
      cancellationReason: input.cancellationReason,
      cancelledBy: input.cancelledBy,
    },
  });
  return prisma.booking.findMany({
    where: {
      recurringEventId,
      startTime: {
        gte: new Date(),
      },
    },
    select: cancelledBookingSelect,
  });
}

async function processCancellationPayment({ booking, teamId, userId }: CancelBookingRecordsInput) {
  const paymentAction = getCancellationPaymentAction(booking.payment);
  if (paymentAction === "REFUND") {
    try {
      await processPaymentRefund({
        booking,
        teamId,
      });
    } catch (error) {
      log.error(`Error processing payment refund for booking ${booking.uid}:`, error);
    }
  } else if (paymentAction === "NO_SHOW_FEE") {
    try {
      await processNoShowFeeOnCancellation({
        booking,
        payments: booking.payment,
        cancelledByUserId: userId,
      });
    } catch (error) {
      log.error(`Error processing no-show fee for booking ${booking.uid}:`, error);
    }
  }
}

async function cancelSingleBooking(input: CancelBookingRecordsInput) {
  const { booking, id, uid } = input;
  if (booking?.eventType?.seatsPerTimeSlot) {
    await prisma.attendee.deleteMany({
      where: {
        bookingId: booking.id,
      },
    });
  }

  const where: Prisma.BookingWhereUniqueInput = uid ? { uid } : { id };

  const updatedBooking = await prisma.booking.update({
    where,
    data: {
      status: BookingStatus.CANCELLED,
      cancellationReason: input.cancellationReason,
      cancelledBy: input.cancelledBy,
      // Assume that canceling the booking is the last action
      iCalSequence: input.evt.iCalSequence || 100,
    },
    select: cancelledBookingSelect,
  });

  await processCancellationPayment(input);

  return [updatedBooking];
}

// by cancelling first, and blocking whilst doing so; we can ensure a cancel
// action always succeeds even if subsequent integrations fail cancellation.
export async function cancelBookingRecords(input: CancelBookingRecordsInput): Promise<CancelledBooking[]> {
  const { recurringEventId } = input.booking;
  if (recurringEventId && shouldCancelRecurringSeries(input.booking, input)) {
    return cancelRecurringSeries({ ...input, recurringEventId });
  }
  return cancelSingleBooking(input);
}
