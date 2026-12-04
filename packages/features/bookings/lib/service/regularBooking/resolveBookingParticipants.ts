import process from "node:process";
import { getFirstDelegationConferencingCredentialAppLocation } from "@calcom/app-store/delegationCredential";
import { OrganizerDefaultConferencingAppType } from "@calcom/app-store/locations";
import { getAppFromSlug } from "@calcom/app-store/utils";
import type { UserRepository } from "@calcom/features/users/repositories/UserRepository";
import { extractBaseEmail } from "@calcom/lib/extract-base-email";
import { userMetadata as userMetadataSchema } from "@calcom/prisma/zod-utils";
import type { CredentialForCalendarService } from "@calcom/types/Credential";
import type { TFunction } from "i18next";
import type { Logger } from "tslog";
import type { Invitee } from "../../handleNewBooking/types";

export function getAttendeeLocaleOnReschedule({
  userReschedulingIsOwner,
  originalRescheduledBookingAttendees,
  bookerEmail,
  language,
  timeZone,
}: {
  userReschedulingIsOwner: boolean;
  originalRescheduledBookingAttendees:
    | { email: string; locale: string | null; timeZone: string }[]
    | undefined;
  bookerEmail: string;
  language: string;
  timeZone: string;
}): { attendeeLanguage: string | null; attendeeTimezone: string } {
  // If the Organizer himself is rescheduling, the booker should be sent the communication in his timezone and locale.
  const attendeeInfoOnReschedule =
    userReschedulingIsOwner && originalRescheduledBookingAttendees
      ? originalRescheduledBookingAttendees.find((attendee) => attendee.email === bookerEmail)
      : null;

  return {
    attendeeLanguage: attendeeInfoOnReschedule ? attendeeInfoOnReschedule.locale : language,
    attendeeTimezone: attendeeInfoOnReschedule ? attendeeInfoOnReschedule.timeZone : timeZone,
  };
}

function resolveOrganizerDefaultLocation({
  organizerMetadata,
  organizationDefaultLocation,
  locationBodyString,
  useOrganizerAppLink,
  organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
}: {
  organizerMetadata: unknown;
  organizationDefaultLocation: string | null;
  locationBodyString: string;
  useOrganizerAppLink: boolean;
  organizerOrFirstDynamicGroupMemberDefaultLocationUrl: string | null | undefined;
}) {
  const metadataParseResult = userMetadataSchema.safeParse(organizerMetadata);
  const defaultConferencingApp = metadataParseResult.success
    ? metadataParseResult.data?.defaultConferencingApp
    : undefined;
  if (defaultConferencingApp?.appSlug) {
    const app = getAppFromSlug(defaultConferencingApp.appSlug);
    return {
      locationBodyString: app?.appData?.location?.type || locationBodyString,
      organizerOrFirstDynamicGroupMemberDefaultLocationUrl: useOrganizerAppLink
        ? defaultConferencingApp.appLink
        : organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
    };
  }
  return {
    locationBodyString: organizationDefaultLocation || "integrations:daily",
    organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
  };
}

export function resolveBookingLocationType({
  locationBodyString: requestedLocation,
  organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
  eventTypeLocations,
  firstUserCredentials,
  organizerMetadata,
  useOrganizerAppLink,
}: {
  locationBodyString: string;
  organizerOrFirstDynamicGroupMemberDefaultLocationUrl: string | null | undefined;
  eventTypeLocations: { type: string }[];
  firstUserCredentials: CredentialForCalendarService[];
  organizerMetadata: unknown;
  // managed and team event types use the organizer's default conferencing app link
  useOrganizerAppLink: boolean;
}): {
  locationBodyString: string;
  organizerOrFirstDynamicGroupMemberDefaultLocationUrl: string | null | undefined;
} {
  let locationBodyString = requestedLocation;
  // If location passed is empty , use default location of event
  // If location of event is not set , use host default
  if (locationBodyString.trim().length == 0) {
    locationBodyString =
      eventTypeLocations.length > 0 ? eventTypeLocations[0].type : OrganizerDefaultConferencingAppType;
  }

  const organizationDefaultLocation = getFirstDelegationConferencingCredentialAppLocation({
    credentials: firstUserCredentials,
  });

  // use host default
  if (locationBodyString != OrganizerDefaultConferencingAppType) {
    return { locationBodyString, organizerOrFirstDynamicGroupMemberDefaultLocationUrl };
  }
  return resolveOrganizerDefaultLocation({
    organizerMetadata,
    organizationDefaultLocation,
    locationBodyString,
    useOrganizerAppLink,
    organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
  });
}

export function filterBookingGuests({
  reqGuests,
  blacklistedGuestEmails,
  emailToRequiresVerification,
  isTeamEventType,
  hostEmails,
  attendeeTimezone,
  tGuests,
}: {
  reqGuests: string[];
  blacklistedGuestEmails: string[];
  emailToRequiresVerification: Map<string, boolean>;
  isTeamEventType: boolean;
  hostEmails: string[];
  attendeeTimezone: string;
  tGuests: TFunction;
}): { guests: Invitee; guestsRemoved: string[] } {
  const guestsRemoved: string[] = [];
  const guests = reqGuests.reduce((guestArray, guest) => {
    const baseGuestEmail = extractBaseEmail(guest).toLowerCase();

    if (blacklistedGuestEmails.some((e) => e.toLowerCase() === baseGuestEmail)) {
      guestsRemoved.push(guest);
      return guestArray;
    }

    if (emailToRequiresVerification.get(baseGuestEmail)) {
      guestsRemoved.push(guest);
      return guestArray;
    }

    // If it's a team event, remove the team member from guests
    if (isTeamEventType && hostEmails.some((email) => email === guest)) {
      return guestArray;
    }
    guestArray.push({
      email: guest,
      name: "",
      firstName: "",
      lastName: "",
      timeZone: attendeeTimezone,
      language: { translate: tGuests, locale: "en" },
    });
    return guestArray;
  }, [] as Invitee);
  return { guests, guestsRemoved };
}

export async function buildBookingAttendees({
  booker,
  attendeeTimezone,
  attendeeLanguage,
  tAttendees,
  tGuests,
  reqGuests,
  isTeamEventType,
  hostEmails,
  userRepository,
  logger,
}: {
  booker: {
    email: string;
    fullName: string;
    phoneNumber?: string;
    name: string | { firstName: string; lastName?: string };
  };
  attendeeTimezone: string;
  attendeeLanguage: string | null;
  tAttendees: TFunction;
  tGuests: TFunction;
  reqGuests: string[] | undefined;
  isTeamEventType: boolean;
  hostEmails: string[];
  userRepository: Pick<UserRepository, "findManyByEmailsWithEmailVerificationSettings">;
  logger: Logger<unknown>;
}): Promise<{ invitee: Invitee; guests: Invitee }> {
  const invitee: Invitee = [
    {
      email: booker.email,
      name: booker.fullName,
      phoneNumber: booker.phoneNumber,
      firstName: (typeof booker.name === "object" && booker.name.firstName) || "",
      lastName: (typeof booker.name === "object" && booker.name.lastName) || "",
      timeZone: attendeeTimezone,
      language: { translate: tAttendees, locale: attendeeLanguage ?? "en" },
    },
  ];

  const blacklistedGuestEmails = process.env.BLACKLISTED_GUEST_EMAILS
    ? process.env.BLACKLISTED_GUEST_EMAILS.split(",")
    : [];

  const guestEmails = (reqGuests || []).map((email) => extractBaseEmail(email).toLowerCase());
  const guestUsers = await userRepository.findManyByEmailsWithEmailVerificationSettings({
    emails: guestEmails,
  });

  const emailToRequiresVerification = new Map<string, boolean>();
  for (const user of guestUsers) {
    const matchedBase = extractBaseEmail(user.matchedEmail ?? user.email).toLowerCase();
    emailToRequiresVerification.set(matchedBase, user.requiresBookerEmailVerification === true);
  }

  const { guests, guestsRemoved } = filterBookingGuests({
    reqGuests: reqGuests || [],
    blacklistedGuestEmails,
    emailToRequiresVerification,
    isTeamEventType,
    hostEmails,
    attendeeTimezone,
    tGuests,
  });

  if (guestsRemoved.length > 0) {
    logger.info("Removed guests from the booking", guestsRemoved);
  }

  return { invitee, guests };
}
