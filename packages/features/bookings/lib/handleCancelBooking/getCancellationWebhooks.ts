import type { GetSubscriberOptions } from "@calcom/features/webhooks/lib/getWebhooks";
import getWebhooks from "@calcom/features/webhooks/lib/getWebhooks";
import type { EventTypeInfo } from "@calcom/features/webhooks/lib/sendPayload";
import getOrgIdFromMemberOrTeamId from "@calcom/lib/getOrgIdFromMemberOrTeamId";
import { getTeamIdFromEventType } from "@calcom/lib/getTeamIdFromEventType";
import type { WebhookTriggerEvents } from "@calcom/prisma/enums";

import type { BookingToCancel } from "./validateCancellation";

export const CANCELLATION_WEBHOOK_TRIGGER: WebhookTriggerEvents = "BOOKING_CANCELLED";

export function getEventTypeInfo(booking: BookingToCancel): EventTypeInfo {
  return {
    eventTitle: booking?.eventType?.title || null,
    eventDescription: booking?.eventType?.description || null,
    requiresConfirmation: booking?.eventType?.requiresConfirmation || null,
    price: booking?.eventType?.price || null,
    currency: booking?.eventType?.currency || null,
    length: booking?.eventType?.length || null,
  };
}

export function getWebhookOrganizerUserId(booking: BookingToCancel, teamId?: number | null) {
  const triggerForUser = !teamId || (teamId && booking.eventType?.parentId);
  return triggerForUser ? booking.userId : null;
}

export async function getCancellationWebhooks(booking: BookingToCancel, platformClientId?: string) {
  const teamId = await getTeamIdFromEventType({
    eventType: {
      team: { id: booking.eventType?.team?.id ?? null },
      parentId: booking?.eventType?.parentId ?? null,
    },
  });
  const organizerUserId = getWebhookOrganizerUserId(booking, teamId);

  const orgId = await getOrgIdFromMemberOrTeamId({ memberId: organizerUserId, teamId });

  const subscriberOptions: GetSubscriberOptions = {
    userId: organizerUserId,
    eventTypeId: booking.eventTypeId as number,
    triggerEvent: CANCELLATION_WEBHOOK_TRIGGER,
    teamId,
    orgId,
    oAuthClientId: platformClientId,
  };

  const eventTypeInfo = getEventTypeInfo(booking);

  const webhooks = await getWebhooks(subscriberOptions);

  return { teamId, eventTypeInfo, webhooks };
}
