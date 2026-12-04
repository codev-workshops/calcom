import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@calcom/prisma", () => ({
  prisma: {
    booking: { update: vi.fn() },
    attendee: { update: vi.fn() },
  },
}));

vi.mock("@calcom/features/bookings/lib/handleNewBooking/getEventTypesFromDB", () => ({
  getEventTypesFromDB: vi.fn(),
}));

vi.mock("@calcom/emails/email-manager", () => ({
  sendReassignedEmailsAndSMS: vi.fn(),
  sendReassignedScheduledEmailsAndSMS: vi.fn(),
  sendReassignedUpdatedEmailsAndSMS: vi.fn(),
}));

vi.mock("@calcom/lib/server/i18n", () => ({
  getTranslation: vi.fn(async (locale: string) => ((key: string) => `${locale}:${key}`) as TFunction),
}));

const { sendReassignedEmailsAndSMS, sendReassignedScheduledEmailsAndSMS, sendReassignedUpdatedEmailsAndSMS } =
  await import("@calcom/emails/email-manager");
const { getEventTypesFromDB } = await import(
  "@calcom/features/bookings/lib/handleNewBooking/getEventTypesFromDB"
);
const { prisma } = await import("@calcom/prisma");
const core = await import("./reassignmentCore");

type EventType = import("./reassignmentCore").ReassignmentEventType;
type Booking = import("./reassignmentCore").ReassignmentBooking;

const t = ((key: string) => key) as TFunction;

const makeUser = (id: number, overrides: Partial<import("./reassignmentCore").ReassignmentUser> = {}) => ({
  id,
  name: `User ${id}`,
  email: `user${id}@example.com`,
  username: `user${id}`,
  locale: "en",
  timeZone: "Europe/London",
  timeFormat: 24,
  ...overrides,
});

const makeAttendee = (id: number, email: string, locale: string | null = "en") => ({
  id,
  email,
  name: `Attendee ${id}`,
  timeZone: "UTC",
  locale,
  bookingId: 1,
  phoneNumber: null,
  noShow: false,
});

const makeEventType = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 10,
    slug: "rr-event",
    title: "RR Event",
    eventName: null,
    description: "desc",
    hosts: [],
    users: [],
    hostGroups: [],
    bookingFields: [],
    team: { id: 5, name: "Team" },
    schedulingType: "ROUND_ROBIN",
    hideOrganizerEmail: false,
    customReplyToEmail: null,
    metadata: {},
    ...overrides,
  }) as unknown as EventType;

const logger = { error: vi.fn() } as unknown as Parameters<typeof core.getReassignableEventType>[0]["log"];

describe("reassignmentCore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getReassignableEventType", () => {
    it("throws when the booking has no event type id", async () => {
      await expect(
        core.getReassignableEventType({ bookingId: 1, eventTypeId: null, log: logger })
      ).rejects.toThrow("Event type not found");
      expect(logger.error).toHaveBeenCalledWith("Booking 1 does not have an event type id");
    });

    it("throws when the event type does not exist", async () => {
      vi.mocked(getEventTypesFromDB).mockResolvedValueOnce(null as never);
      await expect(
        core.getReassignableEventType({ bookingId: 1, eventTypeId: 10, log: logger })
      ).rejects.toThrow("Event type not found");
      expect(logger.error).toHaveBeenCalledWith("Event type 10 not found");
    });

    it("throws when the event type has more than one round robin group", async () => {
      vi.mocked(getEventTypesFromDB).mockResolvedValueOnce(
        makeEventType({ hostGroups: [{ id: "a" }, { id: "b" }] }) as never
      );
      await expect(
        core.getReassignableEventType({ bookingId: 1, eventTypeId: 10, log: logger })
      ).rejects.toThrow("Reassignment not allowed with more than one round robin group");
    });

    it("returns the event type", async () => {
      const eventType = makeEventType();
      vi.mocked(getEventTypesFromDB).mockResolvedValueOnce(eventType as never);
      await expect(
        core.getReassignableEventType({ bookingId: 1, eventTypeId: 10, log: logger })
      ).resolves.toBe(eventType);
    });
  });

  describe("getHostsOrFallbackUsers", () => {
    it("returns the hosts when the event type has hosts", () => {
      const hosts = [{ user: makeUser(1), isFixed: true }];
      const eventType = makeEventType({ hosts });
      expect(core.getHostsOrFallbackUsers(eventType)).toBe(hosts);
    });

    it("maps event type users to non-fixed hosts when there are no hosts", () => {
      const user = makeUser(1);
      const eventType = makeEventType({ users: [user] });
      expect(core.getHostsOrFallbackUsers(eventType)).toEqual([
        {
          user,
          isFixed: false,
          priority: 2,
          weight: 100,
          schedule: null,
          createdAt: new Date(0),
          groupId: null,
        },
      ]);
    });
  });

  describe("findPreviousRRHost", () => {
    const fixed = { isFixed: true, user: makeUser(1) };
    const rrOrganizer = { isFixed: false, user: makeUser(2) };
    const rrAttendee = { isFixed: false, user: makeUser(3) };

    it("returns the first non-fixed host who is the organizer or an attendee", () => {
      const booking = { userId: 2, attendees: [{ email: rrAttendee.user.email }] };
      expect(core.findPreviousRRHost([fixed, rrAttendee, rrOrganizer], booking)).toBe(rrAttendee.user);
      expect(core.findPreviousRRHost([fixed, rrOrganizer, rrAttendee], booking)).toBe(rrOrganizer.user);
    });

    it("ignores fixed hosts", () => {
      const booking = { userId: 1, attendees: [{ email: fixed.user.email }] };
      expect(core.findPreviousRRHost([fixed], booking)).toBeUndefined();
    });
  });

  describe("buildAttendeeList", () => {
    it("excludes the new host, the previous host and team members and translates the rest", async () => {
      const attendees = [
        makeAttendee(1, "new@example.com"),
        makeAttendee(2, "prev@example.com"),
        makeAttendee(3, "member@example.com"),
        makeAttendee(4, "guest@example.com", null),
      ] as Booking["attendees"];

      const list = await core.buildAttendeeList({
        attendees,
        newHostEmail: "new@example.com",
        previousHostEmail: "prev@example.com",
        teamMembers: [{ email: "member@example.com" }],
      });

      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        email: "guest@example.com",
        name: "Attendee 4",
        timeZone: "UTC",
        language: { locale: "en" },
        phoneNumber: undefined,
      });
      expect(list[0].language.translate("hello")).toBe("en:hello");
    });
  });

  describe("buildEventOrganizer", () => {
    it("builds the organizer without timeFormat by default", () => {
      const user = makeUser(1, { name: null, locale: null });
      expect(core.buildEventOrganizer(user, t)).toEqual({
        name: "",
        email: user.email,
        timeZone: user.timeZone,
        language: { translate: t, locale: "en" },
      });
    });

    it("adds timeFormat when requested", () => {
      expect(core.buildEventOrganizer(makeUser(1, { timeFormat: 12 }), t, true)).toMatchObject({
        timeFormat: "h:mma",
      });
    });
  });

  describe("buildEmailMember", () => {
    it("fills defaults for nullable fields", () => {
      const user = makeUser(1, { name: null, username: null, locale: null });
      expect(core.buildEmailMember(user, t)).toEqual({
        ...user,
        name: "",
        username: "",
        timeFormat: "HH:mm",
        language: { translate: t, locale: "en" },
      });
    });
  });

  describe("buildReassignmentCalendarEvent", () => {
    const booking = {
      uid: "uid-1",
      iCalUID: "ical-1",
      title: "Booking title",
      startTime: new Date("2030-01-01T10:00:00Z"),
      endTime: new Date("2030-01-01T10:30:00Z"),
      customInputs: {},
      responses: { name: "Booker", email: "booker@example.com" },
      description: null,
    } as unknown as Booking;
    const params = {
      booking,
      eventType: makeEventType(),
      organizer: core.buildEventOrganizer(makeUser(1), t),
      attendees: [],
      teamMembers: [],
      destinationCalendar: undefined,
      bookingLocation: "integrations:daily",
      orgId: 7,
    };

    it("keeps iCalUID when the organizer did not change", () => {
      const evt = core.buildReassignmentCalendarEvent({ ...params, hasOrganizerChanged: false });
      expect(evt).toMatchObject({
        title: "Booking title",
        uid: "uid-1",
        iCalUID: "ical-1",
        startTime: "2030-01-01T10:00:00Z",
        endTime: "2030-01-01T10:30:00Z",
        type: "rr-event",
        location: "integrations:daily",
        organizationId: 7,
        team: { members: [], name: "Team", id: 5 },
      });
      expect(evt).not.toHaveProperty("conferenceCredentialId");
      expect(evt).not.toHaveProperty("videoCallData");
    });

    it("clears iCalUID and video call data when the organizer changed and applies extra fields", () => {
      const evt = core.buildReassignmentCalendarEvent({
        ...params,
        hasOrganizerChanged: true,
        extraFields: { conferenceCredentialId: 3 },
      });
      expect(evt).toHaveProperty("iCalUID", undefined);
      expect(evt).toHaveProperty("videoCallData", undefined);
      expect(evt.conferenceCredentialId).toBe(3);
    });
  });

  describe("updateBookingOrganizer / updateHostAttendee", () => {
    it("updates the booking to the new host", async () => {
      const booking = { startTime: new Date(0), endTime: new Date(1000) };
      await core.updateBookingOrganizer({
        bookingId: 1,
        booking,
        newHost: { id: 2, email: "new@example.com" },
        title: "New title",
        reassignedById: 9,
        extraData: { reassignReason: "sick" },
      });
      expect(prisma.booking.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1 },
          data: expect.objectContaining({
            userId: 2,
            userPrimaryEmail: "new@example.com",
            title: "New title",
            reassignReason: "sick",
            reassignById: 9,
            idempotencyKey: expect.any(String),
          }),
        })
      );
    });

    it("swaps the host attendee", async () => {
      await core.updateHostAttendee(4, makeUser(2, { name: null }));
      expect(prisma.attendee.update).toHaveBeenCalledWith({
        where: { id: 4 },
        data: { name: "", email: "user2@example.com", timeZone: "Europe/London", locale: "en" },
      });
    });
  });

  describe("sendHostReassignmentEmails", () => {
    const calEvent = { title: "evt" } as Parameters<typeof core.sendHostReassignmentEmails>[0]["calEvent"];
    const base = {
      calEvent,
      eventType: makeEventType({ metadata: { foo: "bar" } }),
      newHost: makeUser(2),
      newHostT: t,
      reassignedByName: "Organizer",
      previousHostT: t,
    };

    it("sends nothing when emails are disabled", async () => {
      const buildPreviousHostEvent = vi.fn();
      await core.sendHostReassignmentEmails({
        ...base,
        emailsEnabled: false,
        previousHost: makeUser(1),
        buildPreviousHostEvent,
      });
      expect(sendReassignedScheduledEmailsAndSMS).not.toHaveBeenCalled();
      expect(sendReassignedEmailsAndSMS).not.toHaveBeenCalled();
      expect(buildPreviousHostEvent).not.toHaveBeenCalled();
    });

    it("emails the new host and the previous host", async () => {
      const previousHost = makeUser(1);
      const previousHostEvt = { title: "old" } as typeof calEvent;
      const buildPreviousHostEvent = vi.fn(() => previousHostEvt);
      await core.sendHostReassignmentEmails({
        ...base,
        emailsEnabled: true,
        reassignedExtras: { reason: "sick" },
        previousHost,
        buildPreviousHostEvent,
      });
      expect(sendReassignedScheduledEmailsAndSMS).toHaveBeenCalledWith({
        calEvent,
        members: [core.buildEmailMember(base.newHost, t)],
        reassigned: { name: "User 2", email: "user2@example.com", reason: "sick", byUser: "Organizer" },
      });
      expect(buildPreviousHostEvent).toHaveBeenCalledWith(previousHost);
      expect(sendReassignedEmailsAndSMS).toHaveBeenCalledWith({
        calEvent: previousHostEvt,
        members: [core.buildEmailMember(previousHost, t)],
        reassignedTo: { name: "User 2", email: "user2@example.com" },
        eventTypeMetadata: { foo: "bar" },
      });
    });

    it("skips the previous host email when there is no previous host", async () => {
      await core.sendHostReassignmentEmails({
        ...base,
        emailsEnabled: true,
        reassignedByName: null,
        buildPreviousHostEvent: vi.fn(),
      });
      expect(sendReassignedScheduledEmailsAndSMS).toHaveBeenCalledWith(
        expect.objectContaining({
          reassigned: { name: "User 2", email: "user2@example.com", byUser: undefined },
        })
      );
      expect(sendReassignedEmailsAndSMS).not.toHaveBeenCalled();
    });
  });

  describe("sendAttendeeUpdateEmails", () => {
    const calEvent = { title: "evt" } as Parameters<typeof core.sendAttendeeUpdateEmails>[0]["calEvent"];
    const eventType = makeEventType();

    it("emails attendees for upcoming events", async () => {
      await core.sendAttendeeUpdateEmails({
        emailsEnabled: true,
        startTime: "2999-01-01T00:00:00Z",
        calEvent,
        eventType,
      });
      expect(sendReassignedUpdatedEmailsAndSMS).toHaveBeenCalledWith({ calEvent, eventTypeMetadata: {} });
    });

    it("does not email attendees for past events or when emails are disabled", async () => {
      await core.sendAttendeeUpdateEmails({
        emailsEnabled: true,
        startTime: "2000-01-01T00:00:00Z",
        calEvent,
        eventType,
      });
      await core.sendAttendeeUpdateEmails({
        emailsEnabled: false,
        startTime: "2999-01-01T00:00:00Z",
        calEvent,
        eventType,
      });
      expect(sendReassignedUpdatedEmailsAndSMS).not.toHaveBeenCalled();
    });
  });
});
