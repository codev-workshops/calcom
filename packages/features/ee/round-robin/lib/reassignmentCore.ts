import { enrichUserWithDelegationCredentialsIncludeServiceAccountKey } from "@calcom/app-store/delegationCredential";
import { eventTypeAppMetadataOptionalSchema } from "@calcom/app-store/zod-utils";
import dayjs from "@calcom/dayjs";
import {
  sendReassignedEmailsAndSMS,
  sendReassignedScheduledEmailsAndSMS,
  sendReassignedUpdatedEmailsAndSMS,
} from "@calcom/emails/email-manager";
import EventManager from "@calcom/features/bookings/lib/EventManager";
import { getAllCredentialsIncludeServiceAccountKey } from "@calcom/features/bookings/lib/getAllCredentialsForUsersOnEvent/getAllCredentials";
import { getBookingResponsesPartialSchema } from "@calcom/features/bookings/lib/getBookingResponsesSchema";
import { getCalEventResponses } from "@calcom/features/bookings/lib/getCalEventResponses";
import { getEventTypesFromDB } from "@calcom/features/bookings/lib/handleNewBooking/getEventTypesFromDB";
import { getEventName } from "@calcom/features/eventtypes/lib/eventNaming";
import { IdempotencyKeyService } from "@calcom/lib/idempotencyKey/idempotencyKeyService";
import { isPrismaObjOrUndefined } from "@calcom/lib/isPrismaObj";
import type logger from "@calcom/lib/logger";
import { getTranslation } from "@calcom/lib/server/i18n";
import { getTimeFormatStringFromUserTimeFormat } from "@calcom/lib/timeFormat";
import { prisma } from "@calcom/prisma";
import type { DestinationCalendar } from "@calcom/prisma/client";
import type { EventTypeMetadata, PlatformClientParams } from "@calcom/prisma/zod-utils";
import type { CalendarEvent, Person } from "@calcom/types/Calendar";
import type { TFunction } from "i18next";

import { handleRescheduleEventManager } from "../handleRescheduleEventManager";
import type { BookingSelectResult } from "../utils/bookingSelect";
import { bookingSelect } from "../utils/bookingSelect";
import { getDestinationCalendar } from "../utils/getDestinationCalendar";

export type ReassignmentEventType = NonNullable<Awaited<ReturnType<typeof getEventTypesFromDB>>>;
export type ReassignmentHost = ReassignmentEventType["hosts"][number];
export type ReassignmentBooking = BookingSelectResult;
export type ReassignmentOrganizer = NonNullable<BookingSelectResult["user"]>;

export type ReassignmentUser = {
  id: number;
  name: string | null;
  email: string;
  username: string | null;
  locale: string | null;
  timeZone: string;
  timeFormat: number | null;
};

type TeamMember = NonNullable<CalendarEvent["team"]>["members"][number];

export async function getReassignableEventType({
  bookingId,
  eventTypeId,
  log,
}: {
  bookingId: number;
  eventTypeId: number | null;
  log: typeof logger;
}) {
  if (!eventTypeId) {
    log.error(`Booking ${bookingId} does not have an event type id`);
    throw new Error("Event type not found");
  }

  const eventType = await getEventTypesFromDB(eventTypeId);
  if (!eventType) {
    log.error(`Event type ${eventTypeId} not found`);
    throw new Error("Event type not found");
  }

  if (eventType.hostGroups && eventType.hostGroups.length > 1) {
    log.error(`Event type ${eventTypeId} has more than one round robin group, reassignment is not allowed`);
    throw new Error("Reassignment not allowed with more than one round robin group");
  }

  return eventType;
}

export function getHostsOrFallbackUsers(eventType: ReassignmentEventType): ReassignmentHost[] {
  if (eventType.hosts.length) return eventType.hosts;
  return eventType.users.map((user) => ({
    user,
    isFixed: false,
    priority: 2,
    weight: 100,
    schedule: null,
    createdAt: new Date(0), // use earliest possible date as fallback
    groupId: null,
  }));
}

/** The current round robin host: the first non-fixed host who is the organizer or an attendee. */
export function findPreviousRRHost<THost extends { isFixed: boolean; user: { id: number; email: string } }>(
  hosts: THost[],
  booking: { userId: number | null; attendees: { email: string }[] }
): THost["user"] | undefined {
  const attendeeEmails = new Set(booking.attendees.map((attendee) => attendee.email));
  return hosts.find(
    (host) => !host.isFixed && (host.user.id === booking.userId || attendeeEmails.has(host.user.email))
  )?.user;
}

export async function buildAttendeeList({
  attendees,
  newHostEmail,
  previousHostEmail,
  teamMembers,
}: {
  attendees: ReassignmentBooking["attendees"];
  newHostEmail: string;
  previousHostEmail?: string;
  teamMembers: { email: string }[];
}): Promise<Person[]> {
  const isHostOrTeamMember = (email: string) =>
    email === newHostEmail ||
    email === previousHostEmail ||
    teamMembers.some((member) => member.email === email);

  return Promise.all(
    attendees
      .filter((attendee) => !isHostOrTeamMember(attendee.email))
      .map((attendee) =>
        getTranslation(attendee.locale ?? "en", "common").then((tAttendee) => ({
          email: attendee.email,
          name: attendee.name,
          timeZone: attendee.timeZone,
          language: { translate: tAttendee, locale: attendee.locale ?? "en" },
          phoneNumber: attendee.phoneNumber || undefined,
        }))
      )
  );
}

export async function buildReassignedBookingTitle({
  eventType,
  booking,
  teamMembers,
  hostName,
  bookingLocation,
  t,
}: {
  eventType: ReassignmentEventType;
  booking: Pick<ReassignmentBooking, "responses" | "startTime" | "endTime">;
  teamMembers: unknown[];
  hostName: string | null;
  bookingLocation: string | null;
  t: TFunction;
}) {
  const responseSchema = getBookingResponsesPartialSchema({
    bookingFields: eventType.bookingFields,
    view: "reschedule",
  });
  const responseSafeParse = await responseSchema.safeParseAsync(booking.responses);
  const responses = responseSafeParse.success ? responseSafeParse.data : undefined;

  return getEventName({
    attendeeName: responses?.name || "Nameless",
    eventType: eventType.title,
    eventName: eventType.eventName,
    // we send on behalf of team if >1 round robin attendee | collective
    teamName: teamMembers.length > 1 ? eventType.team?.name : null,
    host: hostName || "Nameless",
    location: bookingLocation || "integrations:daily",
    bookingFields: { ...responses },
    eventDuration: dayjs(booking.endTime).diff(booking.startTime, "minutes"),
    t,
  });
}

export function updateBookingOrganizer({
  bookingId,
  booking,
  newHost,
  title,
  reassignedById,
  extraData,
}: {
  bookingId: number;
  booking: Pick<ReassignmentBooking, "startTime" | "endTime">;
  newHost: { id: number; email: string };
  title: string;
  reassignedById: number;
  extraData?: { reassignReason?: string };
}) {
  return prisma.booking.update({
    where: { id: bookingId },
    data: {
      userId: newHost.id,
      userPrimaryEmail: newHost.email,
      title,
      ...extraData,
      reassignById: reassignedById,
      idempotencyKey: IdempotencyKeyService.generate({
        startTime: booking.startTime,
        endTime: booking.endTime,
        userId: newHost.id,
        reassignedById,
      }),
    },
    select: bookingSelect,
  });
}

export function updateHostAttendee(
  attendeeId: number,
  newHost: Pick<ReassignmentUser, "name" | "email" | "timeZone" | "locale">
) {
  return prisma.attendee.update({
    where: { id: attendeeId },
    data: {
      name: newHost.name || "",
      email: newHost.email,
      timeZone: newHost.timeZone,
      locale: newHost.locale,
    },
  });
}

export function buildEventOrganizer(
  user: Pick<ReassignmentUser, "name" | "email" | "locale" | "timeZone" | "timeFormat">,
  t: TFunction,
  includeTimeFormat = false
): Person {
  return {
    name: user.name || "",
    email: user.email,
    timeZone: user.timeZone,
    language: { translate: t, locale: user.locale || "en" },
    ...(includeTimeFormat ? { timeFormat: getTimeFormatStringFromUserTimeFormat(user.timeFormat) } : {}),
  };
}

export function buildEmailMember<TUser extends ReassignmentUser>(user: TUser, t: TFunction) {
  return {
    ...user,
    name: user.name || "",
    username: user.username || "",
    timeFormat: getTimeFormatStringFromUserTimeFormat(user.timeFormat),
    language: { translate: t, locale: user.locale || "en" },
  };
}

export function buildReassignmentCalendarEvent({
  booking,
  eventType,
  organizer,
  attendees,
  teamMembers,
  destinationCalendar,
  bookingLocation,
  hasOrganizerChanged,
  platformClientParams,
  orgId,
  extraFields,
}: {
  booking: ReassignmentBooking;
  eventType: ReassignmentEventType;
  organizer: Person;
  attendees: Person[];
  teamMembers: TeamMember[];
  destinationCalendar: DestinationCalendar[] | undefined;
  bookingLocation: string | null;
  hasOrganizerChanged: boolean;
  platformClientParams?: PlatformClientParams;
  orgId: number | null;
  extraFields?: Pick<CalendarEvent, "conferenceCredentialId">;
}): CalendarEvent {
  const evt: CalendarEvent = {
    organizer,
    startTime: dayjs(booking.startTime).utc().format(),
    endTime: dayjs(booking.endTime).utc().format(),
    type: eventType.slug,
    title: booking.title,
    description: eventType.description,
    attendees,
    uid: booking.uid,
    iCalUID: booking.iCalUID,
    destinationCalendar,
    team: {
      members: teamMembers,
      name: eventType.team?.name || "",
      id: eventType.team?.id || 0,
    },
    schedulingType: eventType.schedulingType,
    customInputs: isPrismaObjOrUndefined(booking.customInputs),
    ...getCalEventResponses({
      bookingFields: eventType?.bookingFields ?? null,
      booking,
    }),
    hideOrganizerEmail: eventType.hideOrganizerEmail,
    customReplyToEmail: eventType?.customReplyToEmail,
    location: bookingLocation,
    ...(platformClientParams ? platformClientParams : {}),
    ...extraFields,
    organizationId: orgId,
  };

  if (hasOrganizerChanged) {
    // location might changed and will be new created in eventManager.create (organizer default location)
    evt.videoCallData = undefined;
    // To prevent "The requested identifier already exists" error while updating event, we need to remove iCalUID
    evt.iCalUID = undefined;
  }

  return evt;
}

async function getUserWithCredentials<TUser extends { id: number; email: string }>(user: TUser) {
  const credentials = await prisma.credential.findMany({
    where: { userId: user.id },
    include: { user: { select: { email: true } } },
  });
  return enrichUserWithDelegationCredentialsIncludeServiceAccountKey({
    user: { ...user, credentials },
  });
}

async function deleteOriginalHostEvents({
  evt,
  booking,
  eventType,
  originalOrganizer,
  previousHostDestinationCalendar,
}: {
  evt: CalendarEvent;
  booking: ReassignmentBooking;
  eventType: ReassignmentEventType;
  originalOrganizer: ReassignmentOrganizer;
  previousHostDestinationCalendar: DestinationCalendar | null;
}) {
  const apps = eventTypeAppMetadataOptionalSchema.parse(eventType?.metadata?.apps);
  const previousHostCredentials = await getAllCredentialsIncludeServiceAccountKey(
    originalOrganizer,
    eventType
  );
  const originalHostEventManager = new EventManager(
    { ...originalOrganizer, credentials: previousHostCredentials },
    apps
  );
  const originalOrganizerT = await getTranslation(originalOrganizer.locale || "en", "common");

  const deletionEvent: CalendarEvent = {
    ...evt,
    organizer: {
      id: originalOrganizer.id,
      name: originalOrganizer.name || "",
      email: originalOrganizer.email,
      username: originalOrganizer.username || undefined,
      timeZone: originalOrganizer.timeZone,
      language: { translate: originalOrganizerT, locale: originalOrganizer.locale ?? "en" },
      timeFormat: getTimeFormatStringFromUserTimeFormat(originalOrganizer.timeFormat),
    },
    destinationCalendar: previousHostDestinationCalendar ? [previousHostDestinationCalendar] : [],
    title: booking.title,
  };

  await originalHostEventManager.deleteEventsAndMeetings({
    event: deletionEvent,
    bookingReferences: booking.references,
  });
}

/**
 * Builds the reassigned calendar event, removes the original host's events when the organizer changed
 * and reschedules the event with the credentials of `credentialsUser`.
 */
export async function rescheduleReassignedEvent({
  bookingId,
  booking,
  eventType,
  originalOrganizer,
  newHost,
  credentialsUser,
  hasOrganizerChanged,
  previousHostEmail,
  teamMembers,
  attendees: precomputedAttendees,
  ...eventParams
}: {
  bookingId: number;
  booking: ReassignmentBooking;
  eventType: ReassignmentEventType;
  originalOrganizer: ReassignmentOrganizer;
  newHost: { id: number; email: string };
  credentialsUser: ReassignmentUser & { destinationCalendar: DestinationCalendar | null };
  hasOrganizerChanged: boolean;
  previousHostEmail?: string;
  teamMembers: TeamMember[];
  /** Pass when the attendee list must be built before the booking is updated. */
  attendees?: Person[];
} & Pick<
  Parameters<typeof buildReassignmentCalendarEvent>[0],
  "organizer" | "bookingLocation" | "platformClientParams" | "orgId" | "extraFields"
>) {
  const destinationCalendar = await getDestinationCalendar({
    eventType,
    booking,
    newUserId: newHost.id,
    hasOrganizerChanged,
  });
  // If changed owner, also change destination calendar
  const previousHostDestinationCalendar = hasOrganizerChanged
    ? await prisma.destinationCalendar.findFirst({ where: { userId: originalOrganizer.id } })
    : null;
  const attendees =
    precomputedAttendees ??
    (await buildAttendeeList({
      attendees: booking.attendees,
      newHostEmail: newHost.email,
      previousHostEmail,
      teamMembers,
    }));

  const evt = buildReassignmentCalendarEvent({
    ...eventParams,
    booking,
    eventType,
    attendees,
    teamMembers,
    destinationCalendar,
    hasOrganizerChanged,
  });

  const userWithCredentials = await getUserWithCredentials(credentialsUser);

  // remove the event and meeting using the old host's credentials
  if (hasOrganizerChanged && originalOrganizer.id !== newHost.id) {
    await deleteOriginalHostEvents({
      evt,
      booking,
      eventType,
      originalOrganizer,
      previousHostDestinationCalendar,
    });
  }

  const { evtWithAdditionalInfo } = await handleRescheduleEventManager({
    evt,
    rescheduleUid: booking.uid,
    newBookingId: undefined,
    changedOrganizer: hasOrganizerChanged,
    previousHostDestinationCalendar: previousHostDestinationCalendar ? [previousHostDestinationCalendar] : [],
    initParams: {
      user: userWithCredentials,
      eventType,
    },
    bookingId,
    bookingLocation: eventParams.bookingLocation,
    bookingICalUID: booking.iCalUID,
    bookingMetadata: booking.metadata,
  });

  const { cancellationReason: _cancellationReason, ...evtWithoutCancellationReason } = evtWithAdditionalInfo;

  return { evt, evtWithAdditionalInfo, evtWithoutCancellationReason };
}

/** Sends the "scheduled" email to the new host and the "reassigned" email to the previous host. */
export async function sendHostReassignmentEmails<
  TNewHost extends ReassignmentUser,
  TPreviousHost extends ReassignmentUser,
>({
  emailsEnabled,
  calEvent,
  eventType,
  newHost,
  newHostT,
  reassignedExtras,
  reassignedByName,
  previousHost,
  previousHostT,
  buildPreviousHostEvent,
}: {
  emailsEnabled: boolean;
  calEvent: CalendarEvent;
  eventType: ReassignmentEventType;
  newHost: TNewHost;
  newHostT: TFunction;
  reassignedExtras?: { reason?: string };
  reassignedByName: string | null;
  previousHost?: TPreviousHost;
  previousHostT: TFunction;
  buildPreviousHostEvent: (previousHost: TPreviousHost) => CalendarEvent;
}) {
  if (emailsEnabled) {
    await sendReassignedScheduledEmailsAndSMS({
      calEvent,
      members: [buildEmailMember(newHost, newHostT)],
      reassigned: {
        name: newHost.name,
        email: newHost.email,
        ...reassignedExtras,
        byUser: reassignedByName || undefined,
      },
    });
  }

  if (!previousHost || !emailsEnabled) return;

  await sendReassignedEmailsAndSMS({
    calEvent: buildPreviousHostEvent(previousHost),
    members: [buildEmailMember(previousHost, previousHostT)],
    reassignedTo: { name: newHost.name, email: newHost.email },
    eventTypeMetadata: eventType?.metadata as EventTypeMetadata,
  });
}

/** Sends the event update email to attendees when the event is still upcoming. */
export async function sendAttendeeUpdateEmails({
  emailsEnabled,
  startTime,
  calEvent,
  eventType,
}: {
  emailsEnabled: boolean;
  startTime: string;
  calEvent: CalendarEvent;
  eventType: ReassignmentEventType;
}) {
  if (!emailsEnabled || !dayjs(startTime).isAfter(dayjs())) return;
  await sendReassignedUpdatedEmailsAndSMS({
    calEvent,
    eventTypeMetadata: eventType?.metadata as EventTypeMetadata,
  });
}
