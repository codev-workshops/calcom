import type { EventManagerUser } from "@calcom/features/bookings/lib/EventManager";
import { getBookerBaseUrl } from "@calcom/features/ee/organizations/lib/getBookerUrlServer";
import { getAllWorkflowsFromEventType } from "@calcom/features/ee/workflows/lib/getAllWorkflowsFromEventType";
import getOrgIdFromMemberOrTeamId from "@calcom/lib/getOrgIdFromMemberOrTeamId";
import { getTeamIdFromEventType } from "@calcom/lib/getTeamIdFromEventType";
import { safeStringify } from "@calcom/lib/safeStringify";
import type { TraceContext } from "@calcom/lib/tracing";
import { distributedTracing } from "@calcom/lib/tracing/factory";
import type { PrismaClient } from "@calcom/prisma";
import type { PlatformClientParams } from "@calcom/prisma/zod-utils";
import { EventTypeMetaDataSchema } from "@calcom/prisma/zod-utils";
import type { AdditionalInformation, CalendarEvent } from "@calcom/types/Calendar";

import {
  getCreatedEventMetadata,
  getMeetingUrl,
  haveAllCalendarEventsFailed,
  scheduleCalendarEvents,
} from "./handleConfirmation/calendarEvents";
import { sendConfirmationEmails } from "./handleConfirmation/confirmationEmails";
import { sendBookingPaidWebhooks } from "./handleConfirmation/confirmationPayment";
import { sendConfirmationWebhooks } from "./handleConfirmation/confirmationWebhooks";
import {
  scheduleBookingPaidWorkflows,
  scheduleWorkflowsForConfirmedBookings,
} from "./handleConfirmation/confirmationWorkflows";
import { confirmBookings } from "./handleConfirmation/confirmBookings";
import type { HandleConfirmationBooking } from "./handleConfirmation/types";

export async function handleConfirmation(args: {
  user: EventManagerUser & { username: string | null };
  evt: CalendarEvent;
  recurringEventId?: string;
  prisma: PrismaClient;
  bookingId: number;
  booking: HandleConfirmationBooking;
  paid?: boolean;
  emailsEnabled?: boolean;
  platformClientParams?: PlatformClientParams;
  traceContext: TraceContext;
}): Promise<void> {
  const {
    user,
    evt,
    recurringEventId,
    prisma,
    bookingId,
    booking,
    paid,
    emailsEnabled = true,
    platformClientParams,
    traceContext,
  } = args;
  const eventType = booking.eventType;
  const eventTypeMetadata = EventTypeMetaDataSchema.parse(eventType?.metadata || {});
  const scheduleResult = await scheduleCalendarEvents({ user, evt, eventTypeMetadata, platformClientParams });
  const results = scheduleResult.results;
  let metadata: AdditionalInformation = {};
  const workflows = await getAllWorkflowsFromEventType(eventType, booking.userId);

  const spanContext = distributedTracing.createSpan(traceContext, "handle_confirmation");

  const tracingLogger = distributedTracing.getTracingLogger(spanContext);

  if (haveAllCalendarEventsFailed(results)) {
    const error = {
      errorCode: "BookingCreatingMeetingFailed",
      message: "Booking failed",
    };

    tracingLogger.error(`Booking ${user.username} failed`, safeStringify({ error, results }));
  } else {
    metadata = getCreatedEventMetadata(results);
    await sendConfirmationEmails({
      evt,
      metadata,
      workflows,
      eventTypeMetadata,
      emailsEnabled,
      tracingLogger,
    });
  }

  const meetingUrl = getMeetingUrl(evt, metadata);

  const updatedBookings = await confirmBookings({
    prisma,
    recurringEventId,
    bookingId,
    bookingMetadata: booking.metadata,
    referencesToCreate: scheduleResult.referencesToCreate,
    paid,
    meetingUrl,
  });

  const teamId = await getTeamIdFromEventType({
    eventType: {
      team: { id: eventType?.teamId ?? null },
      parentId: eventType?.parentId ?? null,
    },
  });

  const triggerForUser = !teamId || (teamId && eventType?.parentId);

  const userId = triggerForUser ? booking.userId : null;

  const orgId = await getOrgIdFromMemberOrTeamId({ memberId: userId, teamId });

  const bookerUrl = await getBookerBaseUrl(orgId ?? null);

  //Workflows - set reminders for confirmed events
  await scheduleWorkflowsForConfirmedBookings({
    updatedBookings,
    evt,
    meetingUrl,
    bookerUrl,
    workflows,
    eventTypeMetadata,
    emailsEnabled,
    platformClientParams,
    spanContext,
  });

  try {
    const payload = await sendConfirmationWebhooks({
      evt,
      booking,
      bookingId,
      updatedBookings,
      ownership: { userId, teamId, orgId },
      triggerForUser,
      meetingUrl,
      platformClientParams,
      tracingLogger,
    });

    if (paid) {
      await sendBookingPaidWebhooks({
        prisma,
        evt,
        booking,
        bookingId,
        ownership: { userId, orgId },
        payload,
        platformClientParams,
        tracingLogger,
      });

      await scheduleBookingPaidWorkflows({
        updatedBookings,
        evt,
        meetingUrl,
        bookerUrl,
        workflows,
        smsReminderNumber: booking.smsReminderNumber,
        tracingLogger,
      });
    }
  } catch (error) {
    // Silently fail
    console.error(error);
  }
}
