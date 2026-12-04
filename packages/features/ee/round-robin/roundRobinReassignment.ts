import { enrichHostsWithDelegationCredentials } from "@calcom/app-store/delegationCredential";
import { getLocationValueForDB, OrganizerDefaultConferencingAppType } from "@calcom/app-store/locations";
import dayjs from "@calcom/dayjs";
import { ensureAvailableUsers } from "@calcom/features/bookings/lib/handleNewBooking/ensureAvailableUsers";
import type { IsFixedAwareUser } from "@calcom/features/bookings/lib/handleNewBooking/types";
import { getLuckyUserService } from "@calcom/features/di/containers/LuckyUser";
import AssignmentReasonRecorder, {
  RRReassignmentType,
} from "@calcom/features/ee/round-robin/assignmentReason/AssignmentReasonRecorder";
import { ErrorCode } from "@calcom/lib/errorCodes";
import logger from "@calcom/lib/logger";
import { getTranslation } from "@calcom/lib/server/i18n";
import { prisma } from "@calcom/prisma";
import type { PlatformClientParams } from "@calcom/prisma/zod-utils";
import { userMetadata as userMetadataSchema } from "@calcom/prisma/zod-utils";
import type { CalendarEvent } from "@calcom/types/Calendar";
import type { TFunction } from "i18next";
import { cloneDeep } from "lodash";
import type {
  ReassignmentBooking,
  ReassignmentEventType,
  ReassignmentOrganizer,
  ReassignmentUser,
} from "./lib/reassignmentCore";
import {
  buildAttendeeList,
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
import { handleWorkflowsUpdate } from "./roundRobinManualReassignment";
import { bookingSelect } from "./utils/bookingSelect";
import { getTeamMembers } from "./utils/getTeamMembers";

type Logger = typeof logger;

async function getBookingWithUser(bookingId: number) {
  const booking = await prisma.booking.findUnique({
    where: {
      id: bookingId,
    },
    select: bookingSelect,
  });

  if (!booking) {
    logger.error(`Booking ${bookingId} not found`);
    throw new Error("Booking not found");
  }

  const { user } = booking;
  if (!user) {
    logger.error(`No user associated with booking ${bookingId}`);
    throw new Error("Booking not found");
  }

  return { ...booking, user };
}

async function findReassignedRRHost({
  booking,
  eventType,
  orgId,
  originalOrganizer,
  log,
}: {
  booking: ReassignmentBooking;
  eventType: ReassignmentEventType;
  orgId: number | null;
  originalOrganizer: ReassignmentOrganizer;
  log: Logger;
}) {
  const attendeeEmailsSet = new Set(booking.attendees.map((attendee) => attendee.email));
  const eventTypeHosts = await enrichHostsWithDelegationCredentials({
    orgId,
    hosts: eventType.hosts,
  });
  // Filter out the current attendees of the booking from the event type
  const availableEventTypeUsers = eventTypeHosts.reduce((availableUsers, host) => {
    if (!attendeeEmailsSet.has(host.user.email) && host.user.email !== originalOrganizer.email) {
      availableUsers.push({ ...host.user, isFixed: host.isFixed, priority: host?.priority ?? 2 });
    }
    return availableUsers;
  }, [] as IsFixedAwareUser[]);

  const availableUsers = await ensureAvailableUsers(
    { ...eventType, users: availableEventTypeUsers },
    {
      dateFrom: dayjs(booking.startTime).format(),
      dateTo: dayjs(booking.endTime).format(),
      timeZone: eventType.timeZone || originalOrganizer.timeZone,
    },
    log
  );
  const luckyUserService = getLuckyUserService();
  return luckyUserService.getLuckyUser({
    availableUsers,
    eventType,
    allRRHosts: eventTypeHosts.filter((host) => !host.isFixed), // todo: only use hosts from virtual queue
    routingFormResponse: null,
  });
}

function getNewOrganizerLocation(
  booking: ReassignmentBooking,
  eventType: ReassignmentEventType,
  newOrganizer: { metadata: unknown }
) {
  if (!eventType.locations.some((location) => location.type === OrganizerDefaultConferencingAppType)) {
    return booking.location;
  }
  const organizerMetadataSafeParse = userMetadataSchema.safeParse(newOrganizer.metadata);
  const defaultLocationUrl = organizerMetadataSafeParse.success
    ? organizerMetadataSafeParse?.data?.defaultConferencingApp?.appLink
    : undefined;
  const currentBookingLocation = booking.location || "integrations:daily";
  return (
    defaultLocationUrl || getLocationValueForDB(currentBookingLocation, eventType.locations).bookingLocation
  );
}

async function reassignBookingRecord({
  bookingId,
  booking,
  eventType,
  hasOrganizerChanged,
  reassignedRRHost,
  previousRRHost,
  organizerT,
  teamMembers,
  reassignedById,
}: {
  bookingId: number;
  booking: ReassignmentBooking;
  eventType: ReassignmentEventType;
  hasOrganizerChanged: boolean;
  reassignedRRHost: ReassignmentUser & { metadata: unknown };
  previousRRHost?: { email: string };
  organizerT: TFunction;
  teamMembers: unknown[];
  reassignedById: number;
}) {
  if (!hasOrganizerChanged) {
    const previousRRHostAttendee = booking.attendees.find(
      (attendee) => attendee.email === previousRRHost?.email
    );
    await updateHostAttendee(previousRRHostAttendee!.id, reassignedRRHost);
    return { booking, bookingLocation: booking.location };
  }

  const bookingLocation = getNewOrganizerLocation(booking, eventType, reassignedRRHost);
  const title = await buildReassignedBookingTitle({
    eventType,
    booking,
    teamMembers,
    hostName: reassignedRRHost.name,
    bookingLocation,
    t: organizerT,
  });
  const updatedBooking = await updateBookingOrganizer({
    bookingId,
    booking,
    newHost: reassignedRRHost,
    title,
    reassignedById,
  });
  return { booking: updatedBooking, bookingLocation };
}

function buildCancelledRRHostEvent({
  evt,
  currentBookingTitle,
  hasOrganizerChanged,
  previousRRHost,
  previousRRHostT,
  reassignedRRHost,
}: {
  evt: CalendarEvent;
  currentBookingTitle: string;
  hasOrganizerChanged: boolean;
  previousRRHost: ReassignmentUser;
  previousRRHostT: TFunction;
  reassignedRRHost: { email: string };
}) {
  // Replace the new RR host with the old RR host in the evt object
  const cancelledRRHostEvt = cloneDeep(evt);
  cancelledRRHostEvt.title = currentBookingTitle;
  if (hasOrganizerChanged) {
    cancelledRRHostEvt.organizer = buildEventOrganizer(previousRRHost, previousRRHostT, true);
  } else if (cancelledRRHostEvt.team) {
    // Filter out the new RR host from attendees and add the old RR host
    const newMembersArray = cancelledRRHostEvt.team?.members || [];
    cancelledRRHostEvt.team.members = newMembersArray.filter(
      (member) => member.email !== reassignedRRHost.email
    );
    cancelledRRHostEvt.team.members.unshift({
      id: previousRRHost.id,
      email: previousRRHost.email,
      name: previousRRHost.name || "",
      timeZone: previousRRHost.timeZone,
      language: { translate: previousRRHostT, locale: previousRRHost.locale || "en" },
    });
  }
  return cancelledRRHostEvt;
}

export const roundRobinReassignment = async ({
  bookingId,
  orgId,
  emailsEnabled = true,
  platformClientParams,
  reassignedById,
}: {
  bookingId: number;
  orgId: number | null;
  emailsEnabled?: boolean;
  platformClientParams?: PlatformClientParams;
  reassignedById: number;
}) => {
  const roundRobinReassignLogger = logger.getSubLogger({
    prefix: ["roundRobinReassign", `${bookingId}`],
  });

  roundRobinReassignLogger.info(`User ${reassignedById} initiating round robin reassignment`);

  const originalBooking = await getBookingWithUser(bookingId);
  const eventType = await getReassignableEventType({
    bookingId,
    eventTypeId: originalBooking.eventTypeId,
    log: logger,
  });

  eventType.hosts = getHostsOrFallbackUsers(eventType);

  if (eventType.hosts.length === 0) {
    throw new Error(ErrorCode.EventTypeNoHosts);
  }

  const originalOrganizer = originalBooking.user;
  const previousRRHost = findPreviousRRHost(eventType.hosts, originalBooking);
  const previousRRHostT = await getTranslation(previousRRHost?.locale || "en", "common");

  const reassignedRRHost = await findReassignedRRHost({
    booking: originalBooking,
    eventType,
    orgId,
    originalOrganizer,
    log: roundRobinReassignLogger,
  });

  const hasOrganizerChanged = !previousRRHost || originalBooking.userId === previousRRHost?.id;
  const organizer = hasOrganizerChanged ? reassignedRRHost : originalBooking.user;
  const organizerT = await getTranslation(organizer?.locale || "en", "common");
  const currentBookingTitle = originalBooking.title;
  const reassignedRRHostT = await getTranslation(reassignedRRHost.locale || "en", "common");

  const teamMembers = await getTeamMembers({
    eventTypeHosts: eventType.hosts,
    attendees: originalBooking.attendees,
    organizer: organizer,
    previousHost: previousRRHost || null,
    reassignedHost: reassignedRRHost,
  });

  const attendees = await buildAttendeeList({
    attendees: originalBooking.attendees,
    newHostEmail: reassignedRRHost.email,
    previousHostEmail: previousRRHost?.email,
    teamMembers,
  });

  const { booking, bookingLocation } = await reassignBookingRecord({
    bookingId,
    booking: originalBooking,
    eventType,
    hasOrganizerChanged,
    reassignedRRHost,
    previousRRHost,
    organizerT,
    teamMembers,
    reassignedById,
  });

  roundRobinReassignLogger.info(`Successfully reassigned to user ${reassignedRRHost.id}`);

  await AssignmentReasonRecorder.roundRobinReassignment({
    bookingId,
    reassignById: reassignedById,
    reassignmentType: RRReassignmentType.ROUND_ROBIN,
  });

  const { evt, evtWithAdditionalInfo, evtWithoutCancellationReason } = await rescheduleReassignedEvent({
    bookingId,
    booking,
    eventType,
    originalOrganizer,
    newHost: reassignedRRHost,
    credentialsUser: organizer,
    hasOrganizerChanged,
    teamMembers,
    attendees,
    organizer: buildEventOrganizer(organizer, organizerT, true),
    bookingLocation,
    platformClientParams,
    orgId,
  });

  await sendHostReassignmentEmails({
    emailsEnabled,
    calEvent: evtWithoutCancellationReason,
    eventType,
    newHost: reassignedRRHost,
    newHostT: reassignedRRHostT,
    reassignedByName: originalOrganizer.name,
    previousHost: previousRRHost,
    previousHostT: previousRRHostT,
    buildPreviousHostEvent: (previousHost) =>
      buildCancelledRRHostEvent({
        evt: evtWithAdditionalInfo,
        currentBookingTitle,
        hasOrganizerChanged,
        previousRRHost: previousHost,
        previousRRHostT,
        reassignedRRHost,
      }),
  });

  // Handle changing workflows with organizer
  if (hasOrganizerChanged) {
    const calEvent = evtWithoutCancellationReason;
    await sendAttendeeUpdateEmails({ emailsEnabled, startTime: evt.startTime, calEvent, eventType });
    await handleWorkflowsUpdate({
      booking,
      newUser: reassignedRRHost,
      evt: evtWithAdditionalInfo,
      eventType,
      orgId,
    });
  }

  return {
    bookingId,
    reassignedTo: {
      id: reassignedRRHost.id,
      name: reassignedRRHost.name,
      email: reassignedRRHost.email,
    },
  };
};

export default roundRobinReassignment;
