import process from "node:process";
import type { TFunction } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildBookingAttendees,
  filterBookingGuests,
  getAttendeeLocaleOnReschedule,
  resolveBookingLocationType,
} from "./resolveBookingParticipants";

const { mockGetAppFromSlug, mockGetFirstDelegationLocation } = vi.hoisted(() => ({
  mockGetAppFromSlug: vi.fn(),
  mockGetFirstDelegationLocation: vi.fn(),
}));

vi.mock("@calcom/app-store/utils", () => ({
  getAppFromSlug: mockGetAppFromSlug,
}));

vi.mock("@calcom/app-store/delegationCredential", () => ({
  getFirstDelegationConferencingCredentialAppLocation: mockGetFirstDelegationLocation,
}));

vi.mock("@calcom/app-store/locations", () => ({
  OrganizerDefaultConferencingAppType: "conferencing",
}));

const tAttendees = vi.fn() as unknown as TFunction;
const tGuests = vi.fn() as unknown as TFunction;

describe("resolveBookingParticipants", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetFirstDelegationLocation.mockReturnValue(null);
  });

  describe("getAttendeeLocaleOnReschedule", () => {
    const attendees = [{ email: "booker@example.com", locale: "fr", timeZone: "Europe/Paris" }];

    it("uses the request language and timezone for a normal booking", () => {
      expect(
        getAttendeeLocaleOnReschedule({
          userReschedulingIsOwner: false,
          originalRescheduledBookingAttendees: attendees,
          bookerEmail: "booker@example.com",
          language: "en",
          timeZone: "UTC",
        })
      ).toEqual({ attendeeLanguage: "en", attendeeTimezone: "UTC" });
    });

    it("uses the attendee's stored locale and timezone when the organizer reschedules", () => {
      expect(
        getAttendeeLocaleOnReschedule({
          userReschedulingIsOwner: true,
          originalRescheduledBookingAttendees: attendees,
          bookerEmail: "booker@example.com",
          language: "en",
          timeZone: "UTC",
        })
      ).toEqual({ attendeeLanguage: "fr", attendeeTimezone: "Europe/Paris" });
    });

    it("falls back to the request values when the booker is not an attendee of the original booking", () => {
      expect(
        getAttendeeLocaleOnReschedule({
          userReschedulingIsOwner: true,
          originalRescheduledBookingAttendees: attendees,
          bookerEmail: "other@example.com",
          language: "de",
          timeZone: "Asia/Colombo",
        })
      ).toEqual({ attendeeLanguage: "de", attendeeTimezone: "Asia/Colombo" });
    });
  });

  describe("resolveBookingLocationType", () => {
    const base = {
      locationBodyString: "",
      organizerOrFirstDynamicGroupMemberDefaultLocationUrl: undefined,
      eventTypeLocations: [] as { type: string }[],
      firstUserCredentials: [],
      organizerMetadata: null,
      useOrganizerAppLink: false,
    };

    it("keeps an explicit location", () => {
      expect(resolveBookingLocationType({ ...base, locationBodyString: "integrations:zoom" })).toEqual({
        locationBodyString: "integrations:zoom",
        organizerOrFirstDynamicGroupMemberDefaultLocationUrl: undefined,
      });
    });

    it("uses the first event type location when none was passed", () => {
      expect(
        resolveBookingLocationType({ ...base, eventTypeLocations: [{ type: "inPerson" }, { type: "phone" }] })
      ).toEqual({
        locationBodyString: "inPerson",
        organizerOrFirstDynamicGroupMemberDefaultLocationUrl: undefined,
      });
    });

    it("uses the organizer's default conferencing app and its link for team events", () => {
      mockGetAppFromSlug.mockReturnValue({ appData: { location: { type: "integrations:zoom" } } });
      expect(
        resolveBookingLocationType({
          ...base,
          organizerMetadata: { defaultConferencingApp: { appSlug: "zoom", appLink: "https://zoom.us/j/1" } },
          useOrganizerAppLink: true,
        })
      ).toEqual({
        locationBodyString: "integrations:zoom",
        organizerOrFirstDynamicGroupMemberDefaultLocationUrl: "https://zoom.us/j/1",
      });
      expect(mockGetAppFromSlug).toHaveBeenCalledWith("zoom");
    });

    it("does not use the organizer's app link for individual events", () => {
      mockGetAppFromSlug.mockReturnValue({ appData: { location: { type: "integrations:zoom" } } });
      expect(
        resolveBookingLocationType({
          ...base,
          organizerOrFirstDynamicGroupMemberDefaultLocationUrl: "https://existing",
          organizerMetadata: { defaultConferencingApp: { appSlug: "zoom", appLink: "https://zoom.us/j/1" } },
        })
      ).toEqual({
        locationBodyString: "integrations:zoom",
        organizerOrFirstDynamicGroupMemberDefaultLocationUrl: "https://existing",
      });
    });

    it("keeps the organizer default type when the app has no location type", () => {
      mockGetAppFromSlug.mockReturnValue(undefined);
      expect(
        resolveBookingLocationType({
          ...base,
          organizerMetadata: { defaultConferencingApp: { appSlug: "unknown" } },
        }).locationBodyString
      ).toBe("conferencing");
    });

    it("uses the organization's delegated conferencing location when the organizer has no default app", () => {
      mockGetFirstDelegationLocation.mockReturnValue("integrations:google:meet");
      expect(resolveBookingLocationType(base).locationBodyString).toBe("integrations:google:meet");
    });

    it("falls back to Cal Video", () => {
      expect(resolveBookingLocationType(base).locationBodyString).toBe("integrations:daily");
    });
  });

  describe("filterBookingGuests", () => {
    const base = {
      blacklistedGuestEmails: [] as string[],
      emailToRequiresVerification: new Map<string, boolean>(),
      isTeamEventType: false,
      hostEmails: [] as string[],
      attendeeTimezone: "UTC",
      tGuests,
    };

    it("builds guest invitees", () => {
      expect(filterBookingGuests({ ...base, reqGuests: ["guest@example.com"] })).toEqual({
        guests: [
          {
            email: "guest@example.com",
            name: "",
            firstName: "",
            lastName: "",
            timeZone: "UTC",
            language: { translate: tGuests, locale: "en" },
          },
        ],
        guestsRemoved: [],
      });
    });

    it("removes blacklisted guests, matching case-insensitively on the base email", () => {
      const result = filterBookingGuests({
        ...base,
        reqGuests: ["Spam+tag@Example.com", "ok@example.com"],
        blacklistedGuestEmails: ["SPAM@example.com"],
      });
      expect(result.guests.map((guest) => guest.email)).toEqual(["ok@example.com"]);
      expect(result.guestsRemoved).toEqual(["Spam+tag@Example.com"]);
    });

    it("removes guests that require booker email verification", () => {
      const result = filterBookingGuests({
        ...base,
        reqGuests: ["verify@example.com"],
        emailToRequiresVerification: new Map([["verify@example.com", true]]),
      });
      expect(result).toEqual({ guests: [], guestsRemoved: ["verify@example.com"] });
    });

    it("drops team members from the guests of a team event without reporting them as removed", () => {
      const result = filterBookingGuests({
        ...base,
        reqGuests: ["host@example.com", "guest@example.com"],
        isTeamEventType: true,
        hostEmails: ["host@example.com"],
      });
      expect(result.guests.map((guest) => guest.email)).toEqual(["guest@example.com"]);
      expect(result.guestsRemoved).toEqual([]);
    });

    it("keeps host emails as guests for non-team events", () => {
      const result = filterBookingGuests({
        ...base,
        reqGuests: ["host@example.com"],
        hostEmails: ["host@example.com"],
      });
      expect(result.guests.map((guest) => guest.email)).toEqual(["host@example.com"]);
    });
  });

  describe("buildBookingAttendees", () => {
    const originalBlacklist = process.env.BLACKLISTED_GUEST_EMAILS;
    afterEach(() => {
      if (originalBlacklist === undefined) {
        delete process.env.BLACKLISTED_GUEST_EMAILS;
      } else {
        process.env.BLACKLISTED_GUEST_EMAILS = originalBlacklist;
      }
    });

    it("builds the booker invitee and filters guests using env blacklist and verification settings", async () => {
      process.env.BLACKLISTED_GUEST_EMAILS = "blocked@example.com";
      const userRepository = {
        findManyByEmailsWithEmailVerificationSettings: vi
          .fn()
          .mockResolvedValue([
            { email: "verify@example.com", matchedEmail: null, requiresBookerEmailVerification: true },
          ]),
      };
      const logger = { info: vi.fn() };

      const result = await buildBookingAttendees({
        booker: {
          email: "booker@example.com",
          fullName: "Jane Doe",
          phoneNumber: "+15555555555",
          name: { firstName: "Jane", lastName: "Doe" },
        },
        attendeeTimezone: "Europe/Paris",
        attendeeLanguage: "fr",
        tAttendees,
        tGuests,
        reqGuests: ["Blocked@example.com", "verify@example.com", "guest@example.com"],
        isTeamEventType: false,
        hostEmails: [],
        userRepository: userRepository as unknown as Parameters<
          typeof buildBookingAttendees
        >[0]["userRepository"],
        logger: logger as unknown as Parameters<typeof buildBookingAttendees>[0]["logger"],
      });

      expect(userRepository.findManyByEmailsWithEmailVerificationSettings).toHaveBeenCalledWith({
        emails: ["blocked@example.com", "verify@example.com", "guest@example.com"],
      });
      expect(result.invitee).toEqual([
        {
          email: "booker@example.com",
          name: "Jane Doe",
          phoneNumber: "+15555555555",
          firstName: "Jane",
          lastName: "Doe",
          timeZone: "Europe/Paris",
          language: { translate: tAttendees, locale: "fr" },
        },
      ]);
      expect(result.guests.map((guest) => guest.email)).toEqual(["guest@example.com"]);
      expect(logger.info).toHaveBeenCalledWith("Removed guests from the booking", [
        "Blocked@example.com",
        "verify@example.com",
      ]);
    });

    it("uses empty first/last names and the en locale for a string booker name without language", async () => {
      process.env.BLACKLISTED_GUEST_EMAILS = "";
      const logger = { info: vi.fn() };
      const result = await buildBookingAttendees({
        booker: { email: "booker@example.com", fullName: "Jane", name: "Jane" },
        attendeeTimezone: "UTC",
        attendeeLanguage: null,
        tAttendees,
        tGuests,
        reqGuests: undefined,
        isTeamEventType: false,
        hostEmails: [],
        userRepository: {
          findManyByEmailsWithEmailVerificationSettings: vi.fn().mockResolvedValue([]),
        } as unknown as Parameters<typeof buildBookingAttendees>[0]["userRepository"],
        logger: logger as unknown as Parameters<typeof buildBookingAttendees>[0]["logger"],
      });

      expect(result.invitee[0]).toMatchObject({ firstName: "", lastName: "", language: { locale: "en" } });
      expect(result.guests).toEqual([]);
      expect(logger.info).not.toHaveBeenCalled();
    });
  });
});
