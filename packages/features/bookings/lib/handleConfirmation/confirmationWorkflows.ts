import { scheduleMandatoryReminder } from "@calcom/ee/workflows/lib/reminders/scheduleMandatoryReminder";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import { WorkflowService } from "@calcom/features/ee/workflows/lib/service/WorkflowService";
import type { Workflow } from "@calcom/features/ee/workflows/lib/types";
import { safeStringify } from "@calcom/lib/safeStringify";
import type { TraceContext } from "@calcom/lib/tracing";
import { WorkflowTriggerEvents } from "@calcom/prisma/enums";
import type { EventTypeMetadata, PlatformClientParams } from "@calcom/prisma/zod-utils";
import type { CalendarEvent } from "@calcom/types/Calendar";

import type { ConfirmedBooking, TracingLogger } from "./types";

export function buildCalendarEventForConfirmedBooking({
  evt,
  updatedBooking,
  meetingUrl,
  bookerUrl,
}: {
  evt: CalendarEvent;
  updatedBooking: ConfirmedBooking;
  meetingUrl: string;
  bookerUrl: string;
}) {
  const eventTypeSlug = updatedBooking.eventType?.slug || "";
  const evtOfBooking = {
    ...evt,
    rescheduleReason: updatedBooking.cancellationReason || null,
    metadata: { videoCallUrl: meetingUrl },
    eventType: {
      slug: eventTypeSlug,
      schedulingType: updatedBooking.eventType?.schedulingType,
      hosts: updatedBooking.eventType?.hosts,
    },
    bookerUrl,
  };
  evtOfBooking.startTime = updatedBooking.startTime.toISOString();
  evtOfBooking.endTime = updatedBooking.endTime.toISOString();
  evtOfBooking.uid = updatedBooking.uid;
  return evtOfBooking;
}

export async function scheduleWorkflowsForConfirmedBookings({
  updatedBookings,
  evt,
  meetingUrl,
  bookerUrl,
  workflows,
  eventTypeMetadata,
  emailsEnabled,
  platformClientParams,
  spanContext,
}: {
  updatedBookings: ConfirmedBooking[];
  evt: CalendarEvent;
  meetingUrl: string;
  bookerUrl: string;
  workflows: Workflow[];
  eventTypeMetadata: EventTypeMetadata;
  emailsEnabled: boolean;
  platformClientParams?: PlatformClientParams;
  spanContext: TraceContext;
}): Promise<void> {
  try {
    for (let index = 0; index < updatedBookings.length; index++) {
      const updatedBooking = updatedBookings[index];
      const evtOfBooking = buildCalendarEventForConfirmedBooking({
        evt,
        updatedBooking,
        meetingUrl,
        bookerUrl,
      });
      const isFirstBooking = index === 0;
      const hideBranding = !!updatedBooking.eventType?.owner?.hideBranding;

      if (!eventTypeMetadata?.disableStandardEmails?.all?.attendee) {
        await scheduleMandatoryReminder({
          evt: evtOfBooking,
          workflows,
          requiresConfirmation: false,
          hideBranding,
          seatReferenceUid: evt.attendeeSeatId,
          isPlatformNoEmail: !emailsEnabled && Boolean(platformClientParams?.platformClientId),
          traceContext: spanContext,
        });
      }

      const creditService = new CreditService();

      await WorkflowService.scheduleWorkflowsForNewBooking({
        workflows,
        smsReminderNumber: updatedBooking.smsReminderNumber,
        calendarEvent: evtOfBooking,
        hideBranding,
        isConfirmedByDefault: true,
        isNormalBookingOrFirstRecurringSlot: isFirstBooking,
        isRescheduleEvent: false,
        creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
      });
    }
  } catch (error) {
    // Silently fail
    console.error(error);
  }
}

export function buildCalendarEventForPaidWorkflow({
  evt,
  firstBooking,
  meetingUrl,
  bookerUrl,
}: {
  evt: CalendarEvent;
  firstBooking: ConfirmedBooking;
  meetingUrl: string;
  bookerUrl: string;
}) {
  return {
    ...evt,
    eventType: {
      slug: firstBooking.eventType?.slug || "",
      schedulingType: firstBooking.eventType?.schedulingType,
      hosts:
        firstBooking.eventType?.hosts?.map((host) => ({
          user: {
            email: host.user.email,
            destinationCalendar: host.user.destinationCalendar,
          },
        })) || [],
    },
    bookerUrl: bookerUrl,
    metadata: { videoCallUrl: meetingUrl },
  };
}

export async function scheduleBookingPaidWorkflows({
  updatedBookings,
  evt,
  meetingUrl,
  bookerUrl,
  workflows,
  smsReminderNumber,
  tracingLogger,
}: {
  updatedBookings: ConfirmedBooking[];
  evt: CalendarEvent;
  meetingUrl: string;
  bookerUrl: string;
  workflows: Workflow[];
  smsReminderNumber: string | null;
  tracingLogger: TracingLogger;
}): Promise<void> {
  try {
    const calendarEventForWorkflow = buildCalendarEventForPaidWorkflow({
      evt,
      firstBooking: updatedBookings[0],
      meetingUrl,
      bookerUrl,
    });

    const creditService = new CreditService();

    await WorkflowService.scheduleWorkflowsFilteredByTriggerEvent({
      workflows,
      smsReminderNumber,
      calendarEvent: calendarEventForWorkflow,
      hideBranding: !!updatedBookings[0].eventType?.owner?.hideBranding,
      triggers: [WorkflowTriggerEvents.BOOKING_PAID],
      creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
    });
  } catch (error) {
    tracingLogger.error("Error while scheduling workflow reminders for booking paid", safeStringify(error));
  }
}
