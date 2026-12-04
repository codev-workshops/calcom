import getWebhooks from "@calcom/features/webhooks/lib/getWebhooks";
import sendPayload from "@calcom/features/webhooks/lib/sendOrSchedulePayload";
import type { EventPayloadType } from "@calcom/features/webhooks/lib/sendPayload";
import { safeStringify } from "@calcom/lib/safeStringify";
import type { PrismaClient } from "@calcom/prisma";
import { WebhookTriggerEvents } from "@calcom/prisma/enums";
import type { PlatformClientParams } from "@calcom/prisma/zod-utils";
import type { CalendarEvent } from "@calcom/types/Calendar";

import type { HandleConfirmationBooking, TracingLogger, WebhookOwnership } from "./types";

type BookingPayment = { id: number; success: boolean; externalId: string };

type PaymentMetadata = {
  identifier: string;
  bookingId: number;
  eventTypeId?: number;
  bookerEmail: string;
  eventTitle?: string;
  externalId?: string;
};

export function getSuccessfulPaymentExternalId(payments: BookingPayment[] | undefined): string | undefined {
  const successPayment = payments?.find((item) => item.success);
  return successPayment ? successPayment.externalId : undefined;
}

export async function sendBookingPaidWebhooks({
  prisma,
  evt,
  booking,
  bookingId,
  ownership,
  payload,
  platformClientParams,
  tracingLogger,
}: {
  prisma: PrismaClient;
  evt: CalendarEvent;
  booking: HandleConfirmationBooking;
  bookingId: number;
  ownership: Omit<WebhookOwnership, "teamId">;
  payload: EventPayloadType;
  platformClientParams?: PlatformClientParams;
  tracingLogger: TracingLogger;
}): Promise<void> {
  const eventType = booking.eventType;
  const subscriberMeetingPaid = await getWebhooks({
    userId: ownership.userId,
    eventTypeId: booking.eventTypeId,
    triggerEvent: WebhookTriggerEvents.BOOKING_PAID,
    teamId: eventType?.teamId,
    orgId: ownership.orgId,
    oAuthClientId: platformClientParams?.platformClientId,
  });
  const bookingWithPayment = await prisma.booking.findUnique({
    where: {
      id: bookingId,
    },
    select: {
      payment: {
        select: {
          id: true,
          success: true,
          externalId: true,
        },
      },
    },
  });

  const paymentMetadata: PaymentMetadata = {
    identifier: "cal.com",
    bookingId,
    eventTypeId: eventType?.id,
    bookerEmail: evt.attendees[0].email,
    eventTitle: eventType?.title,
    externalId: getSuccessfulPaymentExternalId(bookingWithPayment?.payment),
  };

  payload.paymentId = bookingWithPayment?.payment?.[0].id;
  payload.metadata = {
    ...paymentMetadata,
  };

  const bookingPaidSubscribers = subscriberMeetingPaid.map((sub) =>
    sendPayload(sub.secret, WebhookTriggerEvents.BOOKING_PAID, new Date().toISOString(), sub, payload).catch(
      (e) => {
        tracingLogger.error(
          `Error executing webhook for event: ${WebhookTriggerEvents.BOOKING_PAID}, URL: ${sub.subscriberUrl}, bookingId: ${evt.bookingId}, bookingUid: ${evt.uid}`,
          safeStringify(e)
        );
      }
    )
  );

  // I don't need to await for this
  void Promise.all(bookingPaidSubscribers);
}
