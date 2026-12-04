import { scheduleMandatoryReminder } from "@calcom/ee/workflows/lib/reminders/scheduleMandatoryReminder";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import type { getAllWorkflowsFromEventType } from "@calcom/features/ee/workflows/lib/getAllWorkflowsFromEventType";
import { WorkflowService } from "@calcom/features/ee/workflows/lib/service/WorkflowService";
import type { FeaturesRepository } from "@calcom/features/flags/features.repository";
import { handleAnalyticsEvents } from "@calcom/features/tasker/tasks/analytics/handleAnalyticsEvents";
import { ENABLE_ASYNC_TASKER } from "@calcom/lib/constants";
import type { TraceContext } from "@calcom/lib/tracing";
import type { PrismaClient } from "@calcom/prisma";
import type { CalendarEvent } from "@calcom/types/Calendar";
import type { PartialReference } from "@calcom/types/EventManager";
import type { Logger } from "tslog";
import type { BookingActionType } from "../../BookingEmailSmsHandler";
import type { getEventType } from "../../handleNewBooking/getEventType";
import { scheduleNoShowTriggers } from "../../handleNewBooking/scheduleNoShowTriggers";
import type { BookingEmailAndSmsTasker } from "../../tasker/BookingEmailAndSmsTasker";
import type { CreatedBooking } from "./persistBooking";

type BookingEventType = Awaited<ReturnType<typeof getEventType>>;

export type PostBookingTasksParams = {
  booking: CreatedBooking;
  evt: CalendarEvent;
  eventType: BookingEventType;
  metadata: { videoCallUrl: string | undefined } | undefined;
  referencesToCreate: PartialReference[];
  rescheduleReason: string | undefined;
  bookerUrl: string;
  workflows: Awaited<ReturnType<typeof getAllWorkflowsFromEventType>>;
  smsReminderNumber: string | null | undefined;
  isConfirmedByDefault: boolean;
  isNormalBookingOrFirstRecurringSlot: boolean;
  rescheduleUid: string | null | undefined;
  noEmail: boolean | undefined;
  isDryRun: boolean;
  noShow: {
    triggerForUser: Parameters<typeof scheduleNoShowTriggers>[0]["triggerForUser"];
    organizerUserId: number;
    eventTypeId: number;
    teamId: number | null | undefined;
    orgId: number | null | undefined;
  };
  analytics: Omit<Parameters<typeof handleAnalyticsEvents>[0], "bookingInfo"> & {
    bookingInfo: { name: string; email: string };
  };
  tasker: {
    action: BookingActionType;
    conferenceCredentialId: number | undefined;
    platformClientId: string | undefined;
    platformRescheduleUrl: string | undefined;
    platformCancelUrl: string | undefined;
    platformBookingUrl: string | undefined;
    isRescheduledByBooker: boolean;
  };
  prismaClient: PrismaClient;
  featuresRepository: FeaturesRepository;
  bookingEmailAndSmsTasker: BookingEmailAndSmsTasker;
  traceContext: TraceContext;
  logger: Logger<unknown>;
};

type EvtWithMetadata = ReturnType<typeof buildEvtWithMetadata>;

function buildEvtWithMetadata({
  evt,
  rescheduleReason,
  metadata,
  eventType,
  bookerUrl,
}: PostBookingTasksParams) {
  return {
    ...evt,
    rescheduleReason,
    metadata,
    eventType: { slug: eventType.slug, schedulingType: eventType.schedulingType, hosts: eventType.hosts },
    bookerUrl,
  };
}

export async function saveBookingReferences({
  booking,
  evt,
  metadata,
  referencesToCreate,
  isDryRun,
  prismaClient,
  logger,
}: PostBookingTasksParams) {
  try {
    if (!isDryRun) {
      await prismaClient.booking.update({
        where: {
          uid: booking.uid,
        },
        data: {
          location: evt.location,
          metadata: { ...(typeof booking.metadata === "object" && booking.metadata), ...metadata },
          references: {
            createMany: {
              data: referencesToCreate,
            },
          },
        },
      });
    }
  } catch (error) {
    logger.error("Error while creating booking references", JSON.stringify({ error }));
  }
}

async function scheduleBookingReminders(params: PostBookingTasksParams, evtWithMetadata: EvtWithMetadata) {
  const { evt, eventType, workflows, isConfirmedByDefault, isDryRun } = params;
  if (!eventType.metadata?.disableStandardEmails?.all?.attendee) {
    await scheduleMandatoryReminder({
      evt: evtWithMetadata,
      workflows,
      requiresConfirmation: !isConfirmedByDefault,
      hideBranding: !!eventType.owner?.hideBranding,
      seatReferenceUid: evt.attendeeSeatId,
      isPlatformNoEmail: params.noEmail && Boolean(params.tasker.platformClientId),
      isDryRun,
      traceContext: params.traceContext,
    });
  }

  try {
    const creditService = new CreditService();

    await WorkflowService.scheduleWorkflowsForNewBooking({
      workflows,
      smsReminderNumber: params.smsReminderNumber || null,
      calendarEvent: evtWithMetadata,
      hideBranding: !!eventType.owner?.hideBranding,
      seatReferenceUid: evt.attendeeSeatId,
      isDryRun,
      isConfirmedByDefault,
      isNormalBookingOrFirstRecurringSlot: params.isNormalBookingOrFirstRecurringSlot,
      isRescheduleEvent: !!params.rescheduleUid,
      creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
    });
  } catch (error) {
    params.logger.error("Error while scheduling workflow reminders", JSON.stringify({ error }));
  }
}

async function scheduleBookingNoShowTriggers({
  booking,
  isConfirmedByDefault,
  noShow,
  isDryRun,
  logger,
}: PostBookingTasksParams) {
  try {
    if (isConfirmedByDefault) {
      await scheduleNoShowTriggers({
        booking: {
          startTime: booking.startTime,
          id: booking.id,
          location: booking.location,
          uid: booking.uid,
        },
        triggerForUser: noShow.triggerForUser,
        organizerUser: { id: noShow.organizerUserId },
        eventTypeId: noShow.eventTypeId,
        teamId: noShow.teamId,
        orgId: noShow.orgId,
        isDryRun,
      });
    }
  } catch (error) {
    logger.error("Error while scheduling no show triggers", JSON.stringify({ error }));
  }
}

async function sendBookingEmailAndSmsTask(params: PostBookingTasksParams, evtWithMetadata: EvtWithMetadata) {
  const { tasker, booking } = params;
  const orgId = params.noShow.orgId;
  try {
    if (orgId) {
      const hasTeamFeature = await params.featuresRepository.checkIfTeamHasFeature(
        orgId,
        "booking-email-sms-tasker"
      );
      if (hasTeamFeature) {
        await params.bookingEmailAndSmsTasker.send({
          action: tasker.action,
          schedulingType: evtWithMetadata.eventType.schedulingType,
          payload: {
            bookingId: booking.id,
            conferenceCredentialId: tasker.conferenceCredentialId,
            platformClientId: tasker.platformClientId,
            platformRescheduleUrl: tasker.platformRescheduleUrl,
            platformCancelUrl: tasker.platformCancelUrl,
            platformBookingUrl: tasker.platformBookingUrl,
            isRescheduledByBooker: tasker.isRescheduledByBooker,
          },
        });
      }
    }
  } catch (err) {
    params.logger.error("bookingEmailAndSmsTasker error:", err);
  }
}

/**
 * Runs everything that follows a booking that needs no payment: saves the booking references, schedules
 * reminders, workflows and no-show triggers, and sends analytics events and the async email/SMS task.
 */
export async function runPostBookingTasks(params: PostBookingTasksParams) {
  await saveBookingReferences(params);

  const evtWithMetadata = buildEvtWithMetadata(params);

  await scheduleBookingReminders(params, evtWithMetadata);
  await scheduleBookingNoShowTriggers(params);

  if (params.isDryRun) return;

  await handleAnalyticsEvents({
    ...params.analytics,
    bookingInfo: {
      ...params.analytics.bookingInfo,
      eventName: "Cal.com lead",
    },
  });

  // Unused until we deploy to trigger.dev production
  // for now we only enable for cal.com org and we keep our current email system
  // cal.com org members will see emails in double while we test
  if (ENABLE_ASYNC_TASKER && !params.noEmail) {
    await sendBookingEmailAndSmsTask(params, evtWithMetadata);
  }
}
