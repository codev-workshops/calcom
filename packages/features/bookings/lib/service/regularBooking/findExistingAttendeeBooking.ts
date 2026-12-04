import dayjs from "@calcom/dayjs";
import { SchedulingType } from "@calcom/prisma/enums";

import type { BookingRepository } from "../../../repositories/BookingRepository";

type ValidAttendeeBooking = NonNullable<
  Awaited<ReturnType<BookingRepository["getValidBookingFromEventTypeForAttendee"]>>
>;

export function shouldCheckExistingAttendeeBooking({
  isConfirmedByDefault,
  userReschedulingIsOwner,
  schedulingType,
}: {
  isConfirmedByDefault: boolean;
  userReschedulingIsOwner: boolean;
  schedulingType: SchedulingType | null;
}): boolean {
  return (!isConfirmedByDefault && !userReschedulingIsOwner) || schedulingType === SchedulingType.ROUND_ROBIN;
}

export function buildExistingBookingResponse<
  TBooking extends {
    userId: number | null;
    paid: boolean;
    payment: Array<{ id: number; uid: string }>;
    user: Record<string, unknown> | null;
  },
  TTroubleshooterData,
>({
  existingBooking,
  paymentPrice,
  isDryRun,
  troubleshooterData,
}: {
  existingBooking: TBooking;
  paymentPrice: number;
  isDryRun: boolean;
  troubleshooterData: TTroubleshooterData;
}) {
  const requiresPayment = !Number.isNaN(paymentPrice) && paymentPrice > 0;
  const hasPayments = existingBooking.payment.length > 0;
  const isPaidBooking = existingBooking.paid || !hasPayments;
  const shouldShowPaymentForm = requiresPayment && !isPaidBooking;
  const firstPayment = shouldShowPaymentForm ? existingBooking.payment[0] : undefined;

  const bookingResponse = {
    ...existingBooking,
    user: {
      ...existingBooking.user,
      email: null,
    },
    paymentRequired: shouldShowPaymentForm,
    seatReferenceUid: "",
  };

  return {
    ...bookingResponse,
    luckyUsers: bookingResponse.userId ? [bookingResponse.userId] : [],
    isDryRun,
    ...(isDryRun ? { troubleshooterData } : {}),
    paymentUid: firstPayment?.uid,
    paymentId: firstPayment?.id,
  };
}

export async function findExistingAttendeeBookingResponse<TTroubleshooterData>({
  bookingRepository,
  eventTypeId,
  schedulingType,
  isConfirmedByDefault,
  userReschedulingIsOwner,
  paymentPrice,
  bookerEmail,
  bookerPhoneNumber,
  bookingStart,
  isDryRun,
  troubleshooterData,
}: {
  bookingRepository: Pick<BookingRepository, "getValidBookingFromEventTypeForAttendee">;
  eventTypeId: number;
  schedulingType: SchedulingType | null;
  isConfirmedByDefault: boolean;
  userReschedulingIsOwner: boolean;
  paymentPrice: number;
  bookerEmail: string;
  bookerPhoneNumber?: string;
  bookingStart: string;
  isDryRun: boolean;
  troubleshooterData: TTroubleshooterData;
}) {
  if (
    !shouldCheckExistingAttendeeBooking({
      isConfirmedByDefault,
      userReschedulingIsOwner,
      schedulingType,
    })
  ) {
    return null;
  }

  const existingBooking: ValidAttendeeBooking | null =
    await bookingRepository.getValidBookingFromEventTypeForAttendee({
      eventTypeId,
      bookerEmail,
      bookerPhoneNumber,
      startTime: new Date(dayjs(bookingStart).utc().format()),
      filterForUnconfirmed: !isConfirmedByDefault,
    });

  if (!existingBooking) {
    return null;
  }

  return buildExistingBookingResponse({
    existingBooking,
    paymentPrice,
    isDryRun,
    troubleshooterData,
  });
}
