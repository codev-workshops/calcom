import { MeetLocationType } from "@calcom/app-store/locations";
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyGoogleMeetResults,
  type BookingEventResult,
  buildDryRunEventManager,
  type CalendarSyncParams,
  getCreatedHangoutLink,
  getRescheduledHangoutLink,
  type RequestedEmailsParams,
  sendBookingRequestedEmails,
  syncBookingCalendarEvents,
} from "./syncBookingCalendarEvents";

const { mockCreate, mockReschedule, mockDeleteEventsAndMeetings, mockEventManagerCtor, mockDeleteReminders } =
  vi.hoisted(() => ({
    mockCreate: vi.fn(),
    mockReschedule: vi.fn(),
    mockDeleteEventsAndMeetings: vi.fn(),
    mockEventManagerCtor: vi.fn(),
    mockDeleteReminders: vi.fn(),
  }));

vi.mock("@calcom/features/bookings/lib/EventManager", () => ({
  default: class {
    constructor(...args: unknown[]) {
      mockEventManagerCtor(...args);
    }
    create = mockCreate;
    reschedule = mockReschedule;
    deleteEventsAndMeetings = mockDeleteEventsAndMeetings;
  },
  placeholderCreatedEvent: { results: [], referencesToCreate: [] },
}));
vi.mock("@calcom/features/ee/workflows/repositories/WorkflowRepository", () => ({
  WorkflowRepository: { deleteAllWorkflowReminders: mockDeleteReminders },
}));
vi.mock("../../getAllCredentialsForUsersOnEvent/refreshCredentials", () => ({
  refreshCredentials: vi.fn(async (credentials: unknown) => credentials),
}));
vi.mock("../../getAllCredentialsForUsersOnEvent/getAllCredentials", () => ({
  getAllCredentialsIncludeServiceAccountKey: vi.fn(async () => []),
}));
vi.mock("../../handleNewBooking/handleAppsStatus", () => ({
  handleAppsStatus: vi.fn(() => [{ appName: "app", success: 1 }]),
}));

const tOrganizer = ((key: string) => key) as unknown as TFunction;
const logger = () => ({ debug: vi.fn(), error: vi.fn(), warn: vi.fn(), silly: vi.fn() });

const googleCalResult = (overrides: Partial<BookingEventResult> = {}) =>
  ({
    type: "google_calendar",
    appName: "Google Calendar",
    success: true,
    uid: "gcal-uid",
    originalEvent: {},
    ...overrides,
  }) as BookingEventResult;

describe("hangout link helpers", () => {
  it("reads the rescheduled hangout link from updated or created events", () => {
    expect(
      getRescheduledHangoutLink(googleCalResult({ updatedEvent: [{ hangoutLink: "a" }] } as never))
    ).toBe("a");
    expect(getRescheduledHangoutLink(googleCalResult({ updatedEvent: { hangoutLink: "b" } } as never))).toBe(
      "b"
    );
    expect(getRescheduledHangoutLink(googleCalResult({ createdEvent: { hangoutLink: "c" } } as never))).toBe(
      "c"
    );
    expect(getRescheduledHangoutLink(undefined)).toBeUndefined();
  });

  it("reads the created hangout link", () => {
    expect(getCreatedHangoutLink(googleCalResult({ createdEvent: { hangoutLink: "c" } } as never))).toBe("c");
    expect(getCreatedHangoutLink(undefined)).toBeUndefined();
  });
});

describe("applyGoogleMeetResults", () => {
  it("adds a failed Google Meet result with a warning when Google Calendar is not installed", () => {
    const results = [googleCalResult({ type: "daily_video" })];
    const log = logger();
    applyGoogleMeetResults({
      results,
      referencesToCreate: [{ type: "daily_video", uid: "d" }],
      getHangoutLink: getCreatedHangoutLink,
      tOrganizer,
      logger: log as never,
    });
    expect(log.warn).toHaveBeenCalledWith("Google Calendar not installed but using Google Meet as location");
    expect(results[1]).toMatchObject({
      type: "conferencing",
      success: false,
      calWarnings: ["google_meet_warning"],
    });
  });

  it("adds the Google Meet result and references when Google Calendar returns a hangout link", () => {
    const results = [
      googleCalResult({ createdEvent: { hangoutLink: "https://meet.google.com/x" } } as never),
    ];
    const referencesToCreate = [{ type: "google_calendar", uid: "gcal-uid", credentialId: 4 }];
    applyGoogleMeetResults({
      results,
      referencesToCreate,
      getHangoutLink: getCreatedHangoutLink,
      tOrganizer,
      logger: logger() as never,
    });
    expect(results[1]).toMatchObject({ type: "conferencing", success: true, uid: "gcal-uid" });
    expect(referencesToCreate).toEqual([
      { type: "google_calendar", uid: "gcal-uid", credentialId: 4, meetingUrl: "https://meet.google.com/x" },
      {
        type: "google_meet_video",
        uid: "gcal-uid",
        credentialId: 4,
        meetingUrl: "https://meet.google.com/x",
      },
    ]);
  });

  it("adds a failed Google Meet result when Google Calendar returns no hangout link", () => {
    const results = [googleCalResult()];
    applyGoogleMeetResults({
      results,
      referencesToCreate: [{ type: "google_calendar", uid: "gcal-uid" }],
      getHangoutLink: getCreatedHangoutLink,
      tOrganizer,
      logger: logger() as never,
    });
    expect(results[1]).toMatchObject({ type: "conferencing", success: false });
    expect(results[1]).not.toHaveProperty("calWarnings");
  });
});

describe("buildDryRunEventManager", () => {
  it("returns empty results for create and reschedule", async () => {
    const manager = buildDryRunEventManager();
    await expect(manager.create()).resolves.toEqual({ results: [], referencesToCreate: [] });
    await expect(manager.reschedule()).resolves.toEqual({ results: [], referencesToCreate: [] });
  });
});

function buildParams(overrides: Partial<CalendarSyncParams> = {}) {
  return {
    evt: { title: "Meeting", description: "changed", attendees: [] },
    booking: { id: 1, uid: "uid-1", iCalUID: "ical-1", location: null },
    eventType: { description: "default", seatsPerTimeSlot: null, metadata: null, schedulingType: null },
    organizerUser: { id: 2, username: "organizer" },
    originalRescheduledBooking: null,
    allCredentials: [],
    isDryRun: false,
    skipCalendarSyncTaskCreation: false,
    areCalendarEventsEnabled: true,
    isConfirmedByDefault: true,
    noEmail: false,
    rescheduleUid: undefined,
    rescheduledBy: undefined,
    changedOrganizer: false,
    skipDeleteEventsAndMeetings: false,
    isBookingRequestedReschedule: false,
    bookingLocation: "integrations:daily",
    organizerDefaultLocationUrl: undefined,
    reqAppsStatus: undefined,
    paymentPrice: 0,
    tOrganizer,
    emailsAndSmsHandler: { send: vi.fn() },
    emailData: {
      additionalNotes: null,
      iCalUID: "ical-1",
      rescheduleReason: undefined,
      isRescheduledByBooker: false,
      users: [],
      eventNameObject: {},
      workflows: [],
      customInputs: {},
    },
    prismaClient: { booking: { update: vi.fn() } },
    logger: logger(),
    ...overrides,
  } as unknown as CalendarSyncParams & {
    emailsAndSmsHandler: { send: ReturnType<typeof vi.fn> };
    prismaClient: { booking: { update: ReturnType<typeof vi.fn> } };
    logger: ReturnType<typeof logger>;
  };
}

describe("syncBookingCalendarEvents", () => {
  beforeEach(() => vi.clearAllMocks());

  it("leaves unconfirmed bookings alone", async () => {
    const params = buildParams({ isConfirmedByDefault: false });
    const result = await syncBookingCalendarEvents(params);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockReschedule).not.toHaveBeenCalled();
    expect(params.emailsAndSmsHandler.send).not.toHaveBeenCalled();
    expect(result).toEqual({ evt: params.evt, referencesToCreate: [], videoCallUrl: undefined });
  });

  it("creates calendar events, saves the new iCalUID and sends confirmed emails", async () => {
    mockCreate.mockImplementation(async (evt) => {
      evt.location = "https://video.example.com";
      evt.iCalUID = "ical-2";
      return {
        results: [{ type: "daily_video", success: true, createdEvent: { hangoutLink: "https://hangout" } }],
        referencesToCreate: [{ type: "daily_video", uid: "ref" }],
      };
    });
    const params = buildParams();
    const result = await syncBookingCalendarEvents(params);
    expect(mockEventManagerCtor).toHaveBeenCalledTimes(1);
    expect(params.booking.location).toBe("https://video.example.com");
    expect(result.evt.description).toBe("default");
    expect(result.evt.appsStatus).toEqual([{ appName: "app", success: 1 }]);
    expect(result.videoCallUrl).toBe("https://hangout");
    expect(result.referencesToCreate).toEqual([{ type: "daily_video", uid: "ref" }]);
    expect(params.prismaClient.booking.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { iCalUID: "ical-2" },
    });
    expect(params.emailsAndSmsHandler.send).toHaveBeenCalledWith(
      expect.objectContaining({ action: "BOOKING_CONFIRMED" })
    );
    expect(result.emailAction).toBe("BOOKING_CONFIRMED");
  });

  it("logs and skips emails when every integration fails to create the event", async () => {
    mockCreate.mockResolvedValue({
      results: [{ type: "google_calendar", success: false }],
      referencesToCreate: [],
    });
    const params = buildParams();
    const result = await syncBookingCalendarEvents(params);
    expect(params.logger.error).toHaveBeenCalledWith(
      "EventManager.create failure in some of the integrations organizer",
      expect.any(String)
    );
    expect(params.emailsAndSmsHandler.send).not.toHaveBeenCalled();
    expect(result.emailAction).toBeUndefined();
  });

  it("uses the dry-run event manager and sends nothing on dry runs", async () => {
    const params = buildParams({ isDryRun: true });
    const result = await syncBookingCalendarEvents(params);
    expect(mockEventManagerCtor).not.toHaveBeenCalled();
    expect(params.emailsAndSmsHandler.send).not.toHaveBeenCalled();
    expect(params.prismaClient.booking.update).not.toHaveBeenCalled();
    expect(result.videoCallUrl).toBeNull();
  });

  it("reschedules the original booking's events and sends rescheduled emails", async () => {
    mockReschedule.mockResolvedValue({
      results: [
        { type: "google_calendar", success: true, updatedEvent: { iCalUID: "ical-3", url: "https://u" } },
      ],
      referencesToCreate: [{ type: "google_calendar", uid: "ref" }],
    });
    const originalRescheduledBooking = {
      uid: "old-uid",
      references: [],
      workflowReminders: [{ id: 1 }],
      destinationCalendar: null,
      user: null,
    };
    const params = buildParams({
      originalRescheduledBooking:
        originalRescheduledBooking as unknown as CalendarSyncParams["originalRescheduledBooking"],
      rescheduledBy: "booker@example.com",
    });
    const result = await syncBookingCalendarEvents(params);
    expect(mockDeleteReminders).toHaveBeenCalledWith([{ id: 1 }]);
    expect(mockReschedule).toHaveBeenCalledWith(result.evt, "old-uid", undefined, false, [], false, false);
    expect(mockDeleteReminders.mock.invocationCallOrder[0]).toBeLessThan(
      mockReschedule.mock.invocationCallOrder[0]
    );
    expect(mockCreate).not.toHaveBeenCalled();
    expect(result.evt.rescheduledBy).toBe("booker@example.com");
    expect(result.evt.iCalUID).toBe("ical-3");
    expect(result.videoCallUrl).toBe("https://u");
    expect(params.emailsAndSmsHandler.send).toHaveBeenCalledWith(
      expect.objectContaining({ action: "BOOKING_RESCHEDULED" })
    );
    expect(result.emailAction).toBe("BOOKING_RESCHEDULED");
  });

  it("deletes the previous host's events when the organizer changed", async () => {
    mockReschedule.mockResolvedValue({ results: [], referencesToCreate: [] });
    const user = {
      id: 7,
      name: "Old",
      email: "old@example.com",
      username: "old",
      timeZone: "UTC",
      locale: null,
    };
    const params = buildParams({
      changedOrganizer: true,
      originalRescheduledBooking: {
        uid: "old-uid",
        references: [],
        workflowReminders: [],
        destinationCalendar: { id: 3 },
        user,
        startTime: new Date("2026-04-01T10:00:00.000Z"),
        endTime: new Date("2026-04-01T10:30:00.000Z"),
        location: "old-location",
        responses: null,
      } as unknown as CalendarSyncParams["originalRescheduledBooking"],
    });
    const result = await syncBookingCalendarEvents(params);
    expect(mockDeleteEventsAndMeetings).toHaveBeenCalledWith({
      event: expect.objectContaining({
        uid: "old-uid",
        startTime: "2026-04-01T10:00:00.000Z",
        location: "old-location",
        destinationCalendar: [{ id: 3 }],
        organizer: expect.objectContaining({ id: 7, email: "old@example.com" }),
      }),
      bookingReferences: [],
    });
    expect(mockDeleteEventsAndMeetings.mock.invocationCallOrder[0]).toBeLessThan(
      mockReschedule.mock.invocationCallOrder[0]
    );
    expect(result.evt.hasOrganizerChanged).toBe(true);
    expect(mockReschedule.mock.calls[0][3]).toBe(true);
    expect(mockReschedule.mock.calls[0][4]).toEqual([{ id: 3 }]);
  });

  it("applies Google Meet results for Google Meet locations", async () => {
    mockCreate.mockResolvedValue({
      results: [googleCalResult({ createdEvent: { hangoutLink: "https://meet.google.com/x" } } as never)],
      referencesToCreate: [{ type: "google_calendar", uid: "gcal-uid" }],
    });
    const params = buildParams({ bookingLocation: MeetLocationType });
    const result = await syncBookingCalendarEvents(params);
    expect(result.referencesToCreate).toHaveLength(2);
    expect(result.videoCallUrl).toBe("https://meet.google.com/x");
  });
});

function buildRequestedParams(overrides: Partial<RequestedEmailsParams> = {}) {
  return {
    evt: { title: "Meeting" },
    eventType: { id: 1 },
    attendees: [],
    additionalNotes: "notes",
    organizerUsername: "organizer",
    isConfirmedByDefault: false,
    noEmail: false,
    bookingRequiresPayment: false,
    isDryRun: false,
    emailsAndSmsHandler: { send: vi.fn() },
    logger: logger(),
    ...overrides,
  } as unknown as RequestedEmailsParams & {
    emailsAndSmsHandler: { send: ReturnType<typeof vi.fn> };
    logger: ReturnType<typeof logger>;
  };
}

describe("sendBookingRequestedEmails", () => {
  it("sends requested emails for bookings that need confirmation", async () => {
    const params = buildRequestedParams();
    await expect(sendBookingRequestedEmails(params)).resolves.toBe("BOOKING_REQUESTED");
    expect(params.emailsAndSmsHandler.send).toHaveBeenCalledWith({
      action: "BOOKING_REQUESTED",
      data: { evt: params.evt, attendees: [], eventType: params.eventType, additionalNotes: "notes" },
    });
  });

  it.each([
    { isConfirmedByDefault: true },
    { noEmail: true },
    { bookingRequiresPayment: true },
  ])("does nothing when %o", async (overrides) => {
    const params = buildRequestedParams(overrides);
    await expect(sendBookingRequestedEmails(params)).resolves.toBeUndefined();
    expect(params.logger.debug).not.toHaveBeenCalled();
    expect(params.emailsAndSmsHandler.send).not.toHaveBeenCalled();
  });

  it("only logs on dry runs", async () => {
    const params = buildRequestedParams({ isDryRun: true });
    await expect(sendBookingRequestedEmails(params)).resolves.toBeUndefined();
    expect(params.logger.debug).toHaveBeenCalled();
    expect(params.emailsAndSmsHandler.send).not.toHaveBeenCalled();
  });
});
