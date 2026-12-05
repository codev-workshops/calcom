import getWebhooks from "@calcom/features/webhooks/lib/getWebhooks";
import { scheduleTrigger } from "@calcom/features/webhooks/lib/scheduleTrigger";
import sendPayload from "@calcom/features/webhooks/lib/sendOrSchedulePayload";
import type { EventPayloadType, EventTypeInfo } from "@calcom/features/webhooks/lib/sendPayload";
import { safeStringify } from "@calcom/lib/safeStringify";
import { WebhookTriggerEvents } from "@calcom/prisma/enums";
import type { PlatformClientParams } from "@calcom/prisma/zod-utils";
import type { CalendarEvent } from "@calcom/types/Calendar";

import { getCalEventResponses } from "../getCalEventResponses";
import { scheduleNoShowTriggers } from "../handleNewBooking/scheduleNoShowTriggers";
import type {
  ConfirmationEventType,
  ConfirmedBooking,
  HandleConfirmationBooking,
  TracingLogger,
  WebhookOwnership,
} from "./types";

type MeetingTriggerEvent =
  | typeof WebhookTriggerEvents.MEETING_STARTED
  | typeof WebhookTriggerEvents.MEETING_ENDED;

function scheduleMeetingTriggers(
  subscribers: Awaited<ReturnType<typeof getWebhooks>>,
  bookings: Parameters<typeof scheduleTrigger>[0]["booking"][],
  triggerEvent: MeetingTriggerEvent
): Promise<unknown>[] {
  return subscribers.flatMap((subscriber) =>
    bookings.map((booking) =>
      scheduleTrigger({
        booking,
        subscriberUrl: subscriber.subscriberUrl,
        subscriber,
        triggerEvent,
      })
    )
  );
}

export function buildConfirmationPayload({
  evt,
  eventType,
  bookingId,
  smsReminderNumber,
  meetingUrl,
  platformClientParams,
}: {
  evt: CalendarEvent;
  eventType: ConfirmationEventType;
  bookingId: number;
  smsReminderNumber: string | null;
  meetingUrl: string;
  platformClientParams?: PlatformClientParams;
}): EventPayloadType {
  const eventTypeInfo: EventTypeInfo = {
    eventTitle: eventType?.title,
    eventDescription: eventType?.description,
    requiresConfirmation: eventType?.requiresConfirmation || null,
    price: eventType?.price,
    currency: eventType?.currency,
    length: eventType?.length,
  };

  return {
    ...evt,
    ...eventTypeInfo,
    bookingId,
    eventTypeId: eventType?.id,
    status: "ACCEPTED",
    smsReminderNumber: smsReminderNumber || undefined,
    metadata: meetingUrl ? { videoCallUrl: meetingUrl } : undefined,
    ...(platformClientParams ? platformClientParams : {}),
  };
}

export async function sendConfirmationWebhooks({
  evt,
  booking,
  bookingId,
  updatedBookings,
  ownership,
  triggerForUser,
  meetingUrl,
  platformClientParams,
  tracingLogger,
}: {
  evt: CalendarEvent;
  booking: HandleConfirmationBooking;
  bookingId: number;
  updatedBookings: ConfirmedBooking[];
  ownership: WebhookOwnership;
  triggerForUser: Parameters<typeof scheduleNoShowTriggers>[0]["triggerForUser"];
  meetingUrl: string;
  platformClientParams?: PlatformClientParams;
  tracingLogger: TracingLogger;
}): Promise<EventPayloadType> {
  const { userId, teamId, orgId } = ownership;
  const eventType = booking.eventType;
  const subscribersBookingCreated = await getWebhooks({
    userId,
    eventTypeId: booking.eventTypeId,
    triggerEvent: WebhookTriggerEvents.BOOKING_CREATED,
    teamId,
    orgId,
    oAuthClientId: platformClientParams?.platformClientId,
  });
  const subscribersMeetingStarted = await getWebhooks({
    userId,
    eventTypeId: booking.eventTypeId,
    triggerEvent: WebhookTriggerEvents.MEETING_STARTED,
    teamId: eventType?.teamId,
    orgId,
    oAuthClientId: platformClientParams?.platformClientId,
  });
  const subscribersMeetingEnded = await getWebhooks({
    userId,
    eventTypeId: booking.eventTypeId,
    triggerEvent: WebhookTriggerEvents.MEETING_ENDED,
    teamId: eventType?.teamId,
    orgId,
    oAuthClientId: platformClientParams?.platformClientId,
  });

  const updatedBookingsWithCalEventResponses = updatedBookings.map((updatedBooking) => {
    return {
      ...updatedBooking,
      ...getCalEventResponses({
        bookingFields: updatedBooking.eventType?.bookingFields ?? null,
        booking: updatedBooking,
      }),
    };
  });

  const scheduleTriggerPromises: Promise<unknown>[] = [
    ...scheduleMeetingTriggers(
      subscribersMeetingStarted,
      updatedBookingsWithCalEventResponses,
      WebhookTriggerEvents.MEETING_STARTED
    ),
    ...scheduleMeetingTriggers(
      subscribersMeetingEnded,
      updatedBookingsWithCalEventResponses,
      WebhookTriggerEvents.MEETING_ENDED
    ),
  ];

  await Promise.all(scheduleTriggerPromises);

  await scheduleNoShowTriggers({
    booking: {
      startTime: booking.startTime,
      id: booking.id,
      location: booking.location,
      uid: booking.uid,
    },
    triggerForUser,
    organizerUser: { id: booking.userId },
    eventTypeId: booking.eventTypeId,
    teamId,
    orgId,
    oAuthClientId: platformClientParams?.platformClientId,
  });

  const payload = buildConfirmationPayload({
    evt,
    eventType,
    bookingId,
    smsReminderNumber: booking.smsReminderNumber,
    meetingUrl,
    platformClientParams,
  });

  const promises = subscribersBookingCreated.map((sub) =>
    sendPayload(
      sub.secret,
      WebhookTriggerEvents.BOOKING_CREATED,
      new Date().toISOString(),
      sub,
      payload
    ).catch((e) => {
      tracingLogger.error(
        `Error executing webhook for event: ${WebhookTriggerEvents.BOOKING_CREATED}, URL: ${sub.subscriberUrl}, bookingId: ${evt.bookingId}, bookingUid: ${evt.uid}, platformClientId: ${platformClientParams?.platformClientId}`,
        safeStringify(e)
      );
    })
  );

  await Promise.all(promises);

  return payload;
}
