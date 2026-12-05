import dayjs from "@calcom/dayjs";
import { verifyCodeUnAuthenticated } from "@calcom/features/auth/lib/verifyCodeUnAuthenticated";
import { ErrorWithCode } from "@calcom/lib/errors";
import { HttpError } from "@calcom/lib/http-error";

import { checkActiveBookingsLimitForBooker } from "../../handleNewBooking/checkActiveBookingsLimitForBooker";
import { checkIfBookerEmailIsBlocked } from "../../handleNewBooking/checkIfBookerEmailIsBlocked";

export async function assertBookerEmailNotBlocked({
  loggedInUserId,
  bookerEmail,
  verificationCode,
  isReschedule,
}: {
  loggedInUserId?: number;
  bookerEmail: string;
  verificationCode?: string;
  isReschedule: boolean;
}): Promise<void> {
  try {
    await checkIfBookerEmailIsBlocked({
      loggedInUserId,
      bookerEmail,
      verificationCode,
      isReschedule,
    });
  } catch (error) {
    if (error instanceof ErrorWithCode) {
      throw new HttpError({ statusCode: 403, message: error.message });
    }
    throw error;
  }
}

export async function checkActiveBookingsLimitForNewBooking({
  rescheduleUid,
  eventTypeId,
  maxActiveBookingsPerBooker,
  bookerEmail,
  bookingStart,
  offerToRescheduleLastBooking,
}: {
  rescheduleUid?: string | null;
  eventTypeId: number;
  maxActiveBookingsPerBooker: number | null;
  bookerEmail: string;
  bookingStart: string;
  offerToRescheduleLastBooking: boolean;
}): Promise<void> {
  if (rescheduleUid) {
    return;
  }

  await checkActiveBookingsLimitForBooker({
    eventTypeId,
    maxActiveBookingsPerBooker,
    bookerEmail,
    bookingStartTime: new Date(dayjs(bookingStart).utc().format()),
    offerToRescheduleLastBooking,
  });
}

export async function verifyBookerEmailCode({
  requiresBookerEmailVerification,
  rescheduleUid,
  verificationCode,
  bookerEmail,
}: {
  requiresBookerEmailVerification: boolean;
  rescheduleUid?: string | null;
  verificationCode?: string;
  bookerEmail: string;
}): Promise<void> {
  if (!requiresBookerEmailVerification || rescheduleUid) {
    return;
  }

  if (!verificationCode) {
    throw new HttpError({
      statusCode: 400,
      message: "email_verification_required",
    });
  }

  try {
    await verifyCodeUnAuthenticated(bookerEmail, verificationCode);
  } catch {
    throw new HttpError({
      statusCode: 400,
      message: "invalid_verification_code",
    });
  }
}
