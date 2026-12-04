import type { getEventTypesFromDB } from "@calcom/features/bookings/lib/handleNewBooking/getEventTypesFromDB";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import { getBookerBaseUrl } from "@calcom/features/ee/organizations/lib/getBookerUrlServer";
import AssignmentReasonRecorder, {
  RRReassignmentType,
} from "@calcom/features/ee/round-robin/assignmentReason/AssignmentReasonRecorder";
import { BookingLocationService } from "@calcom/features/ee/round-robin/lib/bookingLocationService";
import {
  deleteScheduledEmailReminder,
  scheduleEmailReminder,
} from "@calcom/features/ee/workflows/lib/reminders/emailReminderManager";
import { scheduleWorkflowReminders } from "@calcom/features/ee/workflows/lib/reminders/reminderScheduler";
import { getVideoCallUrlFromCalEvent } from "@calcom/lib/CalEventParser";
import { SENDER_NAME } from "@calcom/lib/constants";
import logger from "@calcom/lib/logger";
import { getTranslation } from "@calcom/lib/server/i18n";
import { prisma } from "@calcom/prisma";
import { WorkflowActions, WorkflowMethods, WorkflowTriggerEvents } from "@calcom/prisma/enums";
import type { PlatformClientParams } from "@calcom/prisma/zod-utils";
import type { CalendarEvent } from "@calcom/types/Calendar";
import type { TFunction } from "i18next";
import { cloneDeep } from "lodash";
import type { ReassignmentBooking, ReassignmentEventType, ReassignmentHost } from "./lib/reassignmentCore";
import {
  buildEventOrganizer,
  buildReassignedBookingTitle,
  findPreviousRRHost,
  getHostsOrFallbackUsers,
  getReassignableEventType,
  rescheduleReassignedEvent,
  sendAttendeeUpdateEmails,
  sendHostReassignmentEmails,
  updateBookingOrganizer,
  updateHostAttendee,
} from "./lib/reassignmentCore";
import type { BookingSelectResult } from "./utils/bookingSelect";
import { bookingSelect } from "./utils/bookingSelect";
import { getTeamMembers } from "./utils/getTeamMembers";

enum ErrorCode {
  InvalidRoundRobinHost = "invalid_round_robin_host",
  UserIsFixed = "user_is_round_robin_fixed",
}

type Logger = typeof logger;

async function getBookingWithUser(bookingId: number, log: Logger) {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: bookingSelect,
  });

  if (!booking || !booking.user) {
    log.error(`Booking ${bookingId} not found or has no associated user`);
    throw new Error("Booking not found or has no associated user");
  }

  return { ...booking, user: booking.user };
}

function resolveNewUserHost({
  booking,
  eventTypeHosts,
  newUserId,
}: {
  booking: ReassignmentBooking;
  eventTypeHosts: ReassignmentHost[];
  newUserId: number;
}) {
  const fixedHost = eventTypeHosts.find((host) => host.isFixed);
  const currentRRHost = booking.attendees.find((attendee) =>
    eventTypeHosts.some((host) => !host.isFixed && host.user.email === attendee.email)
  );
  const newUserHost = eventTypeHosts.find((host) => host.user.id === newUserId);

  if (!newUserHost) {
    throw new Error(ErrorCode.InvalidRoundRobinHost);
  }

  if (newUserHost.isFixed) {
    throw new Error(ErrorCode.UserIsFixed);
  }

  const hasOrganizerChanged = !fixedHost && booking.userId !== newUserId;
  return { newUser: newUserHost.user, currentRRHost, hasOrganizerChanged };
}

function getExistingConferenceCredentialId(bookingLocation: string | null, eventType: ReassignmentEventType) {
  if (!bookingLocation) return null;
  // When organizer hasn't changed, still extract conferenceCredentialId from event type locations
  const { conferenceCredentialId } = BookingLocationService.getLocationDetailsFromType({
    locationType: bookingLocation,
    eventTypeLocations: eventType.locations || [],
  });
  return conferenceCredentialId || null;
}

async function reassignBookingRecord({
  bookingId,
  booking,
  eventType,
  hasOrganizerChanged,
  newUser,
  newUserT,
  currentRRHost,
  teamMembers,
  reassignReason,
  reassignedById,
}: {
  bookingId: number;
  booking: ReassignmentBooking;
  eventType: ReassignmentEventType;
  hasOrganizerChanged: boolean;
  newUser: ReassignmentHost["user"];
  newUserT: TFunction;
  currentRRHost?: { id: number };
  teamMembers: unknown[];
  reassignReason?: string;
  reassignedById: number;
}) {
  if (!hasOrganizerChanged) {
    if (currentRRHost) {
      // Update the round-robin host attendee
      await updateHostAttendee(currentRRHost.id, newUser);
    }
    const bookingLocation = booking.location;
    const conferenceCredentialId = getExistingConferenceCredentialId(bookingLocation, eventType);
    return { booking, bookingLocation, conferenceCredentialId };
  }

  // Determine the location for the new host
  const locationResult = BookingLocationService.getLocationForHost({
    hostMetadata: newUser.metadata,
    eventTypeLocations: eventType.locations,
    isManagedEventType: !!eventType.parentId,
    isTeamEventType: !!eventType.teamId,
  });
  const bookingLocation = locationResult.bookingLocation;
  const conferenceCredentialId = locationResult.requiresActualLink
    ? locationResult.conferenceCredentialId
    : null;

  const title = await buildReassignedBookingTitle({
    eventType,
    booking,
    teamMembers,
    hostName: newUser.name,
    bookingLocation,
    t: newUserT,
  });
  const updatedBooking = await updateBookingOrganizer({
    bookingId,
    booking,
    newHost: newUser,
    title,
    reassignedById,
    extraData: { reassignReason },
  });

  await AssignmentReasonRecorder.roundRobinReassignment({
    bookingId,
    reassignReason,
    reassignById: reassignedById,
    reassignmentType: RRReassignmentType.MANUAL,
  });

  return { booking: updatedBooking, bookingLocation, conferenceCredentialId };
}

export const roundRobinManualReassignment = async ({
  bookingId,
  newUserId,
  orgId,
  reassignReason,
  reassignedById,
  emailsEnabled = true,
  platformClientParams,
}: {
  bookingId: number;
  newUserId: number;
  orgId: number | null;
  reassignReason?: string;
  reassignedById: number;
  emailsEnabled?: boolean;
  platformClientParams?: PlatformClientParams;
}) => {
  const roundRobinReassignLogger = logger.getSubLogger({
    prefix: ["roundRobinManualReassign", `${bookingId}`],
  });

  roundRobinReassignLogger.info(`User ${reassignedById} initiating manual reassignment to user ${newUserId}`);

  const originalBooking = await getBookingWithUser(bookingId, roundRobinReassignLogger);
  const eventType = await getReassignableEventType({
    bookingId,
    eventTypeId: originalBooking.eventTypeId,
    log: roundRobinReassignLogger,
  });
  const eventTypeHosts = getHostsOrFallbackUsers(eventType);
  const { newUser, currentRRHost, hasOrganizerChanged } = resolveNewUserHost({
    booking: originalBooking,
    eventTypeHosts,
    newUserId,
  });

  const originalOrganizer = originalBooking.user;
  const newUserT = await getTranslation(newUser.locale || "en", "common");
  const originalOrganizerT = await getTranslation(originalOrganizer.locale || "en", "common");

  const previousRRHost = findPreviousRRHost(eventType.hosts, originalBooking);
  const previousRRHostT = await getTranslation(previousRRHost?.locale || "en", "common");

  const organizer = hasOrganizerChanged ? newUser : (originalBooking.user ?? newUser);

  const teamMembers = await getTeamMembers({
    eventTypeHosts,
    attendees: originalBooking.attendees,
    organizer,
    previousHost: previousRRHost || null,
    reassignedHost: newUser,
  });

  const { booking, bookingLocation, conferenceCredentialId } = await reassignBookingRecord({
    bookingId,
    booking: originalBooking,
    eventType,
    hasOrganizerChanged,
    newUser,
    newUserT,
    currentRRHost,
    teamMembers,
    reassignReason,
    reassignedById,
  });

  const organizerT = await getTranslation(organizer?.locale || "en", "common");

  const { evt, evtWithAdditionalInfo, evtWithoutCancellationReason } = await rescheduleReassignedEvent({
    bookingId,
    booking,
    eventType,
    originalOrganizer,
    newHost: newUser,
    credentialsUser: newUser,
    hasOrganizerChanged,
    previousHostEmail: previousRRHost?.email,
    teamMembers,
    organizer: buildEventOrganizer(organizer, organizerT),
    bookingLocation,
    platformClientParams,
    orgId,
    extraFields: { conferenceCredentialId: conferenceCredentialId ?? undefined },
  });

  await sendHostReassignmentEmails({
    emailsEnabled,
    calEvent: evtWithoutCancellationReason,
    eventType,
    newHost: newUser,
    newHostT: newUserT,
    reassignedExtras: { reason: reassignReason },
    reassignedByName: originalOrganizer.name,
    previousHost: previousRRHost,
    previousHostT: previousRRHostT,
    // Send cancellation email to previous RR host
    buildPreviousHostEvent: () => {
      const cancelledEvt = cloneDeep(evtWithAdditionalInfo);
      cancelledEvt.organizer = buildEventOrganizer(originalOrganizer, originalOrganizerT);
      return cancelledEvt;
    },
  });

  if (hasOrganizerChanged) {
    const calEvent = evtWithoutCancellationReason;
    await sendAttendeeUpdateEmails({ emailsEnabled, startTime: evt.startTime, calEvent, eventType });
    // Handle changing workflows with organizer
    await handleWorkflowsUpdate({ booking, newUser, evt: evtWithAdditionalInfo, eventType, orgId });
  }

  return booking;
};

export async function handleWorkflowsUpdate({
  booking,
  newUser,
  evt,
  eventType,
  orgId,
}: {
  booking: BookingSelectResult;
  newUser: {
    id: number;
    email: string;
    locale?: string | null;
  };
  evt: CalendarEvent;
  eventType: Awaited<ReturnType<typeof getEventTypesFromDB>>;
  orgId: number | null;
}) {
  const workflowReminders = await prisma.workflowReminder.findMany({
    where: {
      bookingUid: booking.uid,
      method: WorkflowMethods.EMAIL,
      scheduled: true,
      OR: [{ cancelled: false }, { cancelled: null }],
      workflowStep: {
        action: WorkflowActions.EMAIL_HOST,
        workflow: {
          trigger: {
            in: [
              WorkflowTriggerEvents.BEFORE_EVENT,
              WorkflowTriggerEvents.NEW_EVENT,
              WorkflowTriggerEvents.AFTER_EVENT,
            ],
          },
        },
      },
    },
    select: {
      id: true,
      referenceId: true,
      workflowStep: {
        select: {
          id: true,
          template: true,
          workflow: {
            select: {
              userId: true,
              teamId: true,
              trigger: true,
              time: true,
              timeUnit: true,
            },
          },
          emailSubject: true,
          reminderBody: true,
          sender: true,
          includeCalendarEvent: true,
          verifiedAt: true,
        },
      },
    },
  });

  const workflowEventMetadata = { videoCallUrl: getVideoCallUrlFromCalEvent(evt) };
  const bookerUrl = await getBookerBaseUrl(orgId);

  for (const workflowReminder of workflowReminders) {
    const workflowStep = workflowReminder.workflowStep;

    if (workflowStep) {
      const workflow = workflowStep.workflow;
      await scheduleEmailReminder({
        evt: {
          ...evt,
          metadata: workflowEventMetadata,
          eventType,
          bookerUrl,
        },
        action: WorkflowActions.EMAIL_HOST,
        triggerEvent: workflow.trigger,
        timeSpan: {
          time: workflow.time,
          timeUnit: workflow.timeUnit,
        },
        sendTo: [newUser.email],
        template: workflowStep.template,
        emailSubject: workflowStep.emailSubject || undefined,
        emailBody: workflowStep.reminderBody || undefined,
        sender: workflowStep.sender || SENDER_NAME,
        hideBranding: true,
        includeCalendarEvent: workflowStep.includeCalendarEvent,
        workflowStepId: workflowStep.id,
        verifiedAt: workflowStep.verifiedAt,
      });
    }

    await deleteScheduledEmailReminder(workflowReminder.id);
  }

  // Send new event workflows to new organizer
  const newEventWorkflows = await prisma.workflow.findMany({
    where: {
      trigger: WorkflowTriggerEvents.NEW_EVENT,
      OR: [
        {
          isActiveOnAll: true,
          teamId: eventType?.teamId,
        },
        {
          activeOn: {
            some: {
              eventTypeId: eventType.id,
            },
          },
        },
        ...(eventType?.teamId
          ? [
              {
                activeOnTeams: {
                  some: {
                    teamId: eventType.teamId,
                  },
                },
              },
            ]
          : []),
        ...(eventType?.team?.parentId
          ? [
              {
                isActiveOnAll: true,
                teamId: eventType.team.parentId,
              },
            ]
          : []),
      ],
    },
    include: {
      steps: {
        where: {
          action: WorkflowActions.EMAIL_HOST,
        },
      },
    },
  });

  const creditService = new CreditService();

  await scheduleWorkflowReminders({
    workflows: newEventWorkflows,
    smsReminderNumber: null,
    calendarEvent: {
      ...evt,
      metadata: workflowEventMetadata,
      eventType: { slug: eventType.slug },
      bookerUrl,
    },
    hideBranding: !!eventType?.owner?.hideBranding,
    creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
  });
}

export default roundRobinManualReassignment;
