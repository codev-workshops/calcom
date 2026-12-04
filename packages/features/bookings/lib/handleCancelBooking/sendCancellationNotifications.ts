import { sendCancelledEmailsAndSMS } from "@calcom/emails/email-manager";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import { getAllWorkflowsFromEventType } from "@calcom/features/ee/workflows/lib/getAllWorkflowsFromEventType";
import { sendCancelledReminders } from "@calcom/features/ee/workflows/lib/reminders/reminderScheduler";
import type getWebhooks from "@calcom/features/webhooks/lib/getWebhooks";
import sendPayload from "@calcom/features/webhooks/lib/sendOrSchedulePayload";
import type { EventTypeInfo } from "@calcom/features/webhooks/lib/sendPayload";
import logger from "@calcom/lib/logger";
import { safeStringify } from "@calcom/lib/safeStringify";
import type { EventTypeMetadata } from "@calcom/prisma/zod-utils";
import { bookingMetadataSchema } from "@calcom/prisma/zod-utils";
import type { CalendarEvent } from "@calcom/types/Calendar";

import { CANCELLATION_WEBHOOK_TRIGGER } from "./getCancellationWebhooks";
import type { BookingToCancel } from "./validateCancellation";

const log = logger.getSubLogger({ prefix: ["handleCancelBooking"] });

export async function sendCancellationWebhooks({
  booking,
  evt,
  webhooks,
  eventTypeInfo,
  cancelledBy,
}: {
  booking: BookingToCancel;
  evt: CalendarEvent;
  webhooks: Awaited<ReturnType<typeof getWebhooks>>;
  eventTypeInfo: EventTypeInfo;
  cancelledBy?: string;
}) {
  const eventTrigger = CANCELLATION_WEBHOOK_TRIGGER;
  const promises = webhooks.map((webhook) =>
    sendPayload(webhook.secret, eventTrigger, new Date().toISOString(), webhook, {
      ...evt,
      ...eventTypeInfo,
      status: "CANCELLED",
      smsReminderNumber: booking.smsReminderNumber || undefined,
      cancelledBy: cancelledBy,
    }).catch((e) => {
      logger.error(
        `Error executing webhook for event: ${eventTrigger}, URL: ${webhook.subscriberUrl}, bookingId: ${evt.bookingId}, bookingUid: ${evt.uid}`,
        safeStringify(e)
      );
    })
  );
  await Promise.all(promises);
}

export function getVideoCallUrlMetadata(bookingMetadata: unknown) {
  const parsedMetadata = bookingMetadataSchema.safeParse(bookingMetadata || {});
  return parsedMetadata.success && parsedMetadata.data?.videoCallUrl
    ? { metadata: { videoCallUrl: parsedMetadata.data.videoCallUrl } }
    : {};
}

export async function sendCancellationWorkflowReminders({
  booking,
  evt,
  bookerUrl,
}: {
  booking: BookingToCancel;
  evt: CalendarEvent;
  bookerUrl: string;
}) {
  const workflows = await getAllWorkflowsFromEventType(booking.eventType, booking.userId);
  const videoCallUrlMetadata = getVideoCallUrlMetadata(booking.metadata);

  const creditService = new CreditService();

  await sendCancelledReminders({
    workflows,
    smsReminderNumber: booking.smsReminderNumber,
    evt: {
      ...evt,
      ...videoCallUrlMetadata,
      bookerUrl,
      ...{
        eventType: {
          slug: booking.eventType?.slug as string,
          schedulingType: booking.eventType?.schedulingType,
          hosts: booking.eventType?.hosts,
        },
      },
    },
    hideBranding: !!booking.eventType?.owner?.hideBranding,
    creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
  });
}

export function shouldSendCancellationEmails(platformClientId?: string, arePlatformEmailsEnabled?: boolean) {
  return !platformClientId || (!!platformClientId && !!arePlatformEmailsEnabled);
}

export async function sendCancellationEmails({
  booking,
  evt,
  platformClientId,
  arePlatformEmailsEnabled,
}: {
  booking: BookingToCancel;
  evt: CalendarEvent;
  platformClientId?: string;
  arePlatformEmailsEnabled?: boolean;
}) {
  try {
    // TODO: if emails fail try to requeue them
    if (shouldSendCancellationEmails(platformClientId, arePlatformEmailsEnabled))
      await sendCancelledEmailsAndSMS(
        evt,
        { eventName: booking?.eventType?.eventName },
        booking?.eventType?.metadata as EventTypeMetadata
      );
  } catch (error) {
    log.error("Error deleting event", error);
  }
}
