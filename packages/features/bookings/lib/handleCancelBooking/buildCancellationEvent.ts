import dayjs from "@calcom/dayjs";
import { getCalEventResponses } from "@calcom/features/bookings/lib/getCalEventResponses";
import { getBookerBaseUrl } from "@calcom/features/ee/organizations/lib/getBookerUrlServer";
import { isPrismaObjOrUndefined } from "@calcom/lib/isPrismaObj";
import { parseRecurringEvent } from "@calcom/lib/isRecurringEvent";
import { getTranslation } from "@calcom/lib/server/i18n";
import { getTimeFormatStringFromUserTimeFormat } from "@calcom/lib/timeFormat";
import prisma from "@calcom/prisma";
import type { CalendarEvent, Person } from "@calcom/types/Calendar";

import type { BookingToCancel } from "./validateCancellation";

type BuildCancellationEventInput = {
  booking: BookingToCancel;
  teamId?: number | null;
  allRemainingBookings?: boolean;
  cancellationReason?: string;
  platformClientId?: string;
  platformRescheduleUrl?: string;
  platformCancelUrl?: string;
  platformBookingUrl?: string;
};

// The first attendee is the booker in all cases, so always consider them as an attendee.
export function isTeamMemberAttendee(index: number, email: string, hostEmails: Set<string>) {
  if (index === 0) return false;
  const isTeamEvent = hostEmails.size > 0;
  return isTeamEvent && hostEmails.has(email);
}

export function getDestinationCalendars(booking: BookingToCancel) {
  if (booking?.destinationCalendar) return [booking.destinationCalendar];
  if (booking?.user.destinationCalendar) return [booking.user.destinationCalendar];
  return [];
}

export function formatBookingTime(time: Date | null | undefined) {
  return time ? dayjs(time).format() : "";
}

async function getAttendeesAndTeamMembers(booking: BookingToCancel) {
  const attendees: Person[] = [];
  const teamMembers: Person[] = [];
  const hostEmails = new Set(booking.eventType?.hosts?.map((host) => host.user.email) ?? []);

  for (let index = 0; index < booking.attendees.length; index++) {
    const attendee = booking.attendees[index];
    const attendeeObject = {
      name: attendee.name,
      email: attendee.email,
      timeZone: attendee.timeZone,
      phoneNumber: attendee.phoneNumber,
      language: {
        translate: await getTranslation(attendee.locale ?? "en", "common"),
        locale: attendee.locale ?? "en",
      },
    };

    if (isTeamMemberAttendee(index, attendee.email, hostEmails)) {
      teamMembers.push(attendeeObject);
    } else {
      attendees.push(attendeeObject);
    }
  }

  return { attendees, teamMembers };
}

function getTeam(booking: BookingToCancel, teamMembers: Person[], teamId?: number | null) {
  if (!teamMembers || !teamId) return {};
  return {
    team: {
      name: booking?.eventType?.team?.name || "Nameless",
      members: teamMembers,
      id: teamId,
    },
  };
}

export async function buildCancellationEvent(input: BuildCancellationEventInput) {
  const { booking, teamId, cancellationReason } = input;

  const organizer = await prisma.user.findUniqueOrThrow({
    where: {
      id: booking.userId,
    },
    select: {
      id: true,
      username: true,
      name: true,
      email: true,
      timeZone: true,
      timeFormat: true,
      locale: true,
    },
  });

  const { attendees: attendeesList, teamMembers } = await getAttendeesAndTeamMembers(booking);
  const tOrganizer = await getTranslation(organizer.locale ?? "en", "common");

  const ownerProfile = await prisma.profile.findFirst({
    where: {
      userId: booking.userId,
    },
  });

  const bookerUrl = await getBookerBaseUrl(
    booking.eventType?.team?.parentId ?? ownerProfile?.organizationId ?? null
  );

  const evt: CalendarEvent = {
    bookerUrl,
    title: booking?.title,
    length: booking?.eventType?.length,
    type: booking?.eventType?.slug as string,
    additionalNotes: booking?.description,
    description: booking.eventType?.description,
    customInputs: isPrismaObjOrUndefined(booking.customInputs),
    eventTypeId: booking.eventTypeId as number,
    ...getCalEventResponses({
      bookingFields: booking.eventType?.bookingFields ?? null,
      booking,
    }),
    startTime: formatBookingTime(booking?.startTime),
    endTime: formatBookingTime(booking?.endTime),
    organizer: {
      id: organizer.id,
      username: organizer.username || undefined,
      usernameInOrg: ownerProfile?.username || undefined,
      email: booking?.userPrimaryEmail ?? organizer.email,
      name: organizer.name ?? "Nameless",
      timeZone: organizer.timeZone,
      timeFormat: getTimeFormatStringFromUserTimeFormat(organizer.timeFormat),
      language: { translate: tOrganizer, locale: organizer.locale ?? "en" },
    },
    attendees: attendeesList,
    uid: booking?.uid,
    bookingId: booking?.id,
    /* Include recurringEvent information only when cancelling all bookings */
    recurringEvent: input.allRemainingBookings
      ? parseRecurringEvent(booking.eventType?.recurringEvent)
      : undefined,
    location: booking?.location,
    destinationCalendar: getDestinationCalendars(booking),
    cancellationReason: cancellationReason,
    ...getTeam(booking, teamMembers, teamId),
    seatsPerTimeSlot: booking.eventType?.seatsPerTimeSlot,
    seatsShowAttendees: booking.eventType?.seatsShowAttendees,
    iCalUID: booking.iCalUID,
    iCalSequence: booking.iCalSequence + 1,
    platformClientId: input.platformClientId,
    platformRescheduleUrl: input.platformRescheduleUrl,
    platformCancelUrl: input.platformCancelUrl,
    hideOrganizerEmail: booking.eventType?.hideOrganizerEmail,
    platformBookingUrl: input.platformBookingUrl,
    customReplyToEmail: booking.eventType?.customReplyToEmail,
    organizationId: ownerProfile?.organizationId ?? null,
  };

  return { evt, bookerUrl };
}
