import { HttpError } from "@calcom/lib/http-error";

import { getSeatedBooking } from "../../handleNewBooking/getSeatedBooking";
import { getOriginalRescheduledBooking } from "../../handleNewBooking/originalRescheduledBookingUtils";
import { isWithinMinimumRescheduleNotice } from "../../reschedule/isWithinMinimumRescheduleNotice";

export async function validateRescheduleRestrictions({
  rescheduleUid,
  userId,
  eventType,
}: {
  rescheduleUid: string | null | undefined;
  userId: number | null;
  eventType: { seatsPerTimeSlot: number | null; minimumRescheduleNotice?: number | null } | null | undefined;
}): Promise<void> {
  if (!rescheduleUid || !eventType) {
    return; // Not a reschedule, skip validation
  }

  const bookingSeat = rescheduleUid ? await getSeatedBooking(rescheduleUid) : null;
  const actualRescheduleUid = bookingSeat ? bookingSeat.booking.uid : rescheduleUid;

  if (!actualRescheduleUid) {
    return; // No valid reschedule UID
  }

  try {
    const originalRescheduledBooking = await getOriginalRescheduledBooking(
      actualRescheduleUid,
      !!eventType.seatsPerTimeSlot
    );

    // Check if user is the organizer
    const isUserOrganizer =
      userId && originalRescheduledBooking.userId && userId === originalRescheduledBooking.userId;

    // Check minimum reschedule notice (only for non-organizers)
    const { minimumRescheduleNotice } = originalRescheduledBooking.eventType || {};
    if (
      !isUserOrganizer &&
      isWithinMinimumRescheduleNotice(originalRescheduledBooking.startTime, minimumRescheduleNotice ?? null)
    ) {
      throw new HttpError({
        statusCode: 403,
        message: "Rescheduling is not allowed within the minimum notice period before the event",
      });
    }
  } catch (error) {
    // Re-throw HttpError (including our 403 validation error)
    if (error instanceof HttpError) {
      throw error;
    }
    // For other errors (like booking not found), let the service handle it later
    // We don't want to fail early validation for these cases
  }
}

export async function resolveRescheduleBookingContext({
  rescheduleUid: reqRescheduleUid,
  hasSeatsPerTimeSlot,
}: {
  rescheduleUid?: string;
  hasSeatsPerTimeSlot: boolean;
}) {
  const bookingSeat = reqRescheduleUid ? await getSeatedBooking(reqRescheduleUid) : null;
  const rescheduleUid = bookingSeat ? bookingSeat.booking.uid : reqRescheduleUid;
  const originalRescheduledBooking = rescheduleUid
    ? await getOriginalRescheduledBooking(rescheduleUid, hasSeatsPerTimeSlot)
    : null;

  return {
    bookingSeat,
    rescheduleUid,
    originalRescheduledBooking,
  };
}

export function isNormalOrFirstRecurringBooking(
  allRecurringDates: unknown,
  isFirstRecurringSlot: boolean | undefined
): boolean {
  return allRecurringDates ? !!isFirstRecurringSlot : true;
}
