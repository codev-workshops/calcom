import dayjs from "@calcom/dayjs";
import { handleWebhookTrigger } from "@calcom/features/bookings/lib/handleWebhookTrigger";
import type { GetSubscriberOptions } from "@calcom/features/webhooks/lib/getWebhooks";
import getWebhooks from "@calcom/features/webhooks/lib/getWebhooks";
import {
  cancelNoShowTasksForBooking,
  deleteWebhookScheduledTriggers,
  scheduleTrigger,
} from "@calcom/features/webhooks/lib/scheduleTrigger";
import type { EventPayloadType, EventTypeInfo } from "@calcom/features/webhooks/lib/sendPayload";
import { safeStringify } from "@calcom/lib/safeStringify";
import type { TraceContext } from "@calcom/lib/tracing";
import { BookingStatus, WebhookTriggerEvents } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import type { Logger } from "tslog";
import type { BookingType } from "../../handleNewBooking/originalRescheduledBookingUtils";
import type { AssignmentReason, CreatedBooking } from "./persistBooking";

type OriginalBooking = NonNullable<BookingType>;

export type BookingWebhookDataParams = {
  evt: CalendarEvent;
  eventTypeInfo: EventTypeInfo;
  booking: Pick<CreatedBooking, "id" | "smsReminderNumber">;
  originalRescheduledBooking: Pick<OriginalBooking, "id" | "startTime" | "endTime"> | null;
  rescheduleUid: string | undefined;
  metadata: { videoCallUrl: string } | undefined;
  reqBodyMetadata: EventPayloadType["metadata"];
  eventTypeId: number;
  rescheduledBy: string | undefined;
  assignmentReason: AssignmentReason | undefined;
};

export function buildBookingWebhookData({
  evt,
  eventTypeInfo,
  booking,
  originalRescheduledBooking,
  rescheduleUid,
  metadata,
  reqBodyMetadata,
  eventTypeId,
  rescheduledBy,
  assignmentReason,
}: BookingWebhookDataParams): EventPayloadType {
  return {
    ...evt,
    ...eventTypeInfo,
    bookingId: booking?.id,
    rescheduleId: originalRescheduledBooking?.id || undefined,
    rescheduleUid,
    rescheduleStartTime: originalRescheduledBooking?.startTime
      ? dayjs(originalRescheduledBooking?.startTime).utc().format()
      : undefined,
    rescheduleEndTime: originalRescheduledBooking?.endTime
      ? dayjs(originalRescheduledBooking?.endTime).utc().format()
      : undefined,
    metadata: { ...metadata, ...reqBodyMetadata },
    eventTypeId,
    status: "ACCEPTED",
    smsReminderNumber: booking?.smsReminderNumber || undefined,
    rescheduledBy,
    ...(assignmentReason ? { assignmentReason: [assignmentReason] } : {}),
  };
}

export type BookingWebhooksParams = {
  booking: CreatedBooking;
  originalRescheduledBooking: OriginalBooking | null;
  rescheduleUid: string | null | undefined;
  isConfirmedByDefault: boolean;
  calEventResponses: unknown;
  subscriberOptions: GetSubscriberOptions;
  subscriberOptionsMeetingEnded: GetSubscriberOptions;
  subscriberOptionsMeetingStarted: GetSubscriberOptions;
  eventTrigger: WebhookTriggerEvents;
  webhookData: EventPayloadType;
  isDryRun: boolean;
  traceContext: TraceContext;
  logger: Logger<unknown>;
};

export async function scheduleMeetingWebhookTriggers({
  booking,
  originalRescheduledBooking,
  rescheduleUid,
  calEventResponses,
  subscriberOptionsMeetingEnded,
  subscriberOptionsMeetingStarted,
  isDryRun,
  logger,
}: BookingWebhooksParams) {
  const subscribersMeetingEnded = await getWebhooks(subscriberOptionsMeetingEnded);
  const subscribersMeetingStarted = await getWebhooks(subscriberOptionsMeetingStarted);

  const deleteWebhookScheduledTriggerPromises: Promise<unknown>[] = [];
  const scheduleTriggerPromises = [];

  if (rescheduleUid && originalRescheduledBooking) {
    //delete all scheduled triggers for meeting ended and meeting started of booking
    deleteWebhookScheduledTriggerPromises.push(
      deleteWebhookScheduledTriggers({
        booking: originalRescheduledBooking,
        isDryRun,
      })
    );
    deleteWebhookScheduledTriggerPromises.push(
      cancelNoShowTasksForBooking({
        bookingUid: originalRescheduledBooking.uid,
      })
    );
  }

  if (booking && booking.status === BookingStatus.ACCEPTED) {
    const bookingWithCalEventResponses = {
      ...booking,
      responses: calEventResponses,
    };
    for (const subscriber of subscribersMeetingEnded) {
      scheduleTriggerPromises.push(
        scheduleTrigger({
          booking: bookingWithCalEventResponses,
          subscriberUrl: subscriber.subscriberUrl,
          subscriber,
          triggerEvent: WebhookTriggerEvents.MEETING_ENDED,
          isDryRun,
        })
      );
    }

    for (const subscriber of subscribersMeetingStarted) {
      scheduleTriggerPromises.push(
        scheduleTrigger({
          booking: bookingWithCalEventResponses,
          subscriberUrl: subscriber.subscriberUrl,
          subscriber,
          triggerEvent: WebhookTriggerEvents.MEETING_STARTED,
          isDryRun,
        })
      );
    }
  }

  const scheduledTriggerResults = await Promise.allSettled([
    ...deleteWebhookScheduledTriggerPromises,
    ...scheduleTriggerPromises,
  ]);
  const failures = scheduledTriggerResults.filter((result) => result.status === "rejected");

  if (failures.length > 0) {
    logger.error(
      "Error while scheduling or canceling webhook triggers",
      safeStringify({
        errors: failures.map((f) => f.reason),
      })
    );
  }
}

/**
 * Sends the BOOKING_CREATED / BOOKING_RESCHEDULED webhooks (and schedules MEETING_STARTED / MEETING_ENDED triggers)
 * for confirmed bookings, or the BOOKING_REQUESTED webhook for bookings that need confirmation.
 */
export async function triggerBookingWebhooks(params: BookingWebhooksParams) {
  const { subscriberOptions, webhookData, isDryRun, traceContext } = params;
  // We are here so, booking doesn't require payment and booking is also created in DB already, through createBooking call
  if (params.isConfirmedByDefault) {
    await scheduleMeetingWebhookTriggers(params);

    // Send Webhook call if hooked to BOOKING_CREATED & BOOKING_RESCHEDULED
    await handleWebhookTrigger({
      subscriberOptions,
      eventTrigger: params.eventTrigger,
      webhookData,
      isDryRun,
      traceContext,
    });
    return;
  }
  // if eventType requires confirmation we will trigger the BOOKING REQUESTED Webhook
  const eventTrigger: WebhookTriggerEvents = WebhookTriggerEvents.BOOKING_REQUESTED;
  subscriberOptions.triggerEvent = eventTrigger;
  webhookData.status = "PENDING";
  await handleWebhookTrigger({
    subscriberOptions,
    eventTrigger,
    webhookData,
    isDryRun,
    traceContext,
  });
}
