import process from "node:process";
import { WorkflowActions, WorkflowMethods, WorkflowTemplates } from "@calcom/prisma/enums";
import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prismaMock from "../../../../../tests/libs/__mocks__/prismaMock";
import type { PartialWorkflowReminder } from "../lib/getWorkflowReminders";
import { select } from "../lib/getWorkflowReminders";
import { scheduleSmsOrFallbackEmail } from "../lib/reminders/messageDispatcher";
import customTemplate from "../lib/reminders/templates/customTemplate";
import smsReminderTemplate from "../lib/reminders/templates/smsReminderTemplate";
import { bulkShortenLinks } from "../lib/reminders/utils";
import { WorkflowOptOutService } from "../lib/service/workflowOptOutService";
import { handler } from "./scheduleSMSReminders";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}));

vi.mock("@calcom/lib/server/i18n", () => ({
  getTranslation: vi.fn(async (locale: string) => {
    const t = (key: string) => `${locale}:${key}`;
    return t;
  }),
}));

vi.mock("@calcom/features/bookings/lib/getCalEventResponses", () => ({
  getCalEventResponses: vi.fn(() => ({ responses: {} })),
}));

vi.mock("@calcom/features/ee/organizations/lib/getBookerUrlServer", () => ({
  getBookerBaseUrl: vi.fn(async () => "https://cal.test"),
}));

const { getByReferenceUidWithAttendeeDetails, hasAvailableCredits } = vi.hoisted(() => ({
  getByReferenceUidWithAttendeeDetails: vi.fn(),
  hasAvailableCredits: vi.fn(),
}));

vi.mock("@calcom/features/bookings/repositories/BookingSeatRepository", () => ({
  BookingSeatRepository: class {
    getByReferenceUidWithAttendeeDetails = getByReferenceUidWithAttendeeDetails;
  },
}));

vi.mock("@calcom/features/ee/billing/credit-service", () => ({
  CreditService: class {
    hasAvailableCredits = hasAvailableCredits;
  },
}));

vi.mock("../lib/reminders/messageDispatcher", () => ({ scheduleSmsOrFallbackEmail: vi.fn() }));

vi.mock("../lib/reminders/utils", () => ({ bulkShortenLinks: vi.fn() }));

vi.mock("../lib/reminders/templates/customTemplate", () => ({ default: vi.fn() }));

vi.mock("../lib/reminders/templates/smsReminderTemplate", () => ({ default: vi.fn() }));

vi.mock("../lib/service/workflowOptOutService", () => ({
  WorkflowOptOutService: { addOptOutMessage: vi.fn() },
}));

type JsonResponse = { body: Record<string, unknown>; status: number };
type SmsReminder = PartialWorkflowReminder & { retryCount: number };

const CRON_API_KEY = "cron-key";
const scheduledDate = new Date("2030-01-01T10:00:00.000Z");

function buildRequest({ header, query }: { header?: string; query?: string } = {}): NextRequest {
  const url = new URL("https://app.cal.test/api/cron/workflows/scheduleSMSReminders");
  if (query) url.searchParams.set("apiKey", query);
  const headers = new Headers();
  if (header) headers.set("authorization", header);
  return { headers, nextUrl: url } as unknown as NextRequest;
}

async function callHandler(req: NextRequest = buildRequest({ header: CRON_API_KEY })) {
  return (await handler(req)) as unknown as JsonResponse;
}

function buildReminder(overrides: Partial<SmsReminder> = {}): SmsReminder {
  return {
    id: 1,
    isMandatoryReminder: false,
    scheduledDate,
    uuid: "reminder-uuid",
    seatReferenceId: null,
    retryCount: 1,
    workflowStep: {
      id: 31,
      action: WorkflowActions.SMS_ATTENDEE,
      sendTo: "+15550000002",
      reminderBody: "Hi {ATTENDEE}",
      template: WorkflowTemplates.CUSTOM,
      sender: "Cal",
      workflow: { userId: 11, teamId: 12 },
    },
    booking: {
      startTime: new Date("2030-01-01T12:00:00.000Z"),
      endTime: new Date("2030-01-01T12:30:00.000Z"),
      location: "Office",
      description: "Notes",
      metadata: { videoCallUrl: "https://video.test/abc" },
      customInputs: null,
      responses: {},
      uid: "booking-uid",
      userPrimaryEmail: null,
      smsReminderNumber: null,
      title: "Booking title",
      attendees: [
        {
          id: 21,
          email: "attendee@example.com",
          name: "Attendee",
          timeZone: "Europe/London",
          locale: "fr",
          phoneNumber: "+15550000001",
          bookingId: 1,
          noShow: false,
        },
      ],
      user: {
        id: 11,
        email: "organizer@example.com",
        name: "Organizer",
        timeZone: "America/New_York",
        locale: "de",
        timeFormat: 24,
      },
      eventType: {
        slug: "intro",
        title: "Intro call",
        bookingFields: null,
        team: { parentId: undefined, hideBranding: false },
        hosts: [],
      },
    },
    ...overrides,
  } as SmsReminder;
}

describe("scheduleSMSReminders handler", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_API_KEY = CRON_API_KEY;
    prismaMock.workflowReminder.findMany.mockResolvedValue([]);
    prismaMock.workflowReminder.update.mockResolvedValue({} as never);
    prismaMock.workflowReminder.delete.mockResolvedValue({} as never);
    prismaMock.profile.findFirst.mockResolvedValue(null);
    getByReferenceUidWithAttendeeDetails.mockResolvedValue(null);
    vi.mocked(bulkShortenLinks).mockImplementation(async (links: string[]) =>
      links.map((link) => ({ shortLink: `short(${link})` }))
    );
    vi.mocked(customTemplate).mockImplementation((text: string) => ({ text: `text:${text}`, html: "" }));
    vi.mocked(smsReminderTemplate).mockReturnValue("Reminder SMS");
    vi.mocked(WorkflowOptOutService.addOptOutMessage).mockImplementation(
      async (message: string) => `${message} [opt-out]`
    );
    vi.mocked(scheduleSmsOrFallbackEmail).mockResolvedValue({ sid: "SM123" });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("authorization", () => {
    it("returns 401 when the api key does not match", async () => {
      const res = await callHandler(buildRequest({ header: "wrong" }));
      expect(res).toEqual({ body: { message: "Not authenticated" }, status: 401 });
      expect(prismaMock.workflowReminder.findMany).not.toHaveBeenCalled();
    });

    it("accepts the api key from the query string", async () => {
      const res = await callHandler(buildRequest({ query: CRON_API_KEY }));
      expect(res).toEqual({ body: { ok: true }, status: 200 });
    });
  });

  it("fetches unscheduled SMS reminders for the next two hours with their retry count", async () => {
    vi.useFakeTimers({ now: new Date("2030-01-01T09:00:00.000Z"), toFake: ["Date"] });
    try {
      await callHandler();
    } finally {
      vi.useRealTimers();
    }
    expect(prismaMock.workflowReminder.findMany).toHaveBeenCalledWith({
      where: {
        method: WorkflowMethods.SMS,
        scheduled: false,
        scheduledDate: {
          gte: new Date("2030-01-01T09:00:00.000Z"),
          lte: "2030-01-01T11:00:00.000Z",
        },
        retryCount: { lt: 3 },
      },
      select: { ...select, retryCount: true },
    });
  });

  it("returns ok when there is nothing to schedule", async () => {
    const res = await callHandler();
    expect(res).toEqual({ body: { ok: true }, status: 200 });
  });

  it("schedules a custom attendee SMS and marks the reminder scheduled", async () => {
    prismaMock.workflowReminder.findMany.mockResolvedValue([buildReminder()] as never);

    const res = await callHandler();

    expect(res).toEqual({ body: { message: "SMS scheduled" }, status: 200 });
    expect(bulkShortenLinks).toHaveBeenCalledWith([
      "https://video.test/abc",
      "https://cal.test/booking/booking-uid?cancel=true&cancelledBy=attendee@example.com",
      "https://cal.test/reschedule/booking-uid?rescheduledBy=attendee@example.com",
    ]);
    const [body, variables, locale, timeFormat] = vi.mocked(customTemplate).mock.calls[0];
    expect(body).toBe("Hi {ATTENDEE}");
    expect(locale).toBe("fr");
    expect(timeFormat).toBe("HH:mm");
    expect(variables).toEqual(
      expect.objectContaining({
        eventName: "Intro call",
        organizerName: "Organizer",
        attendeeName: "Attendee",
        attendeeEmail: "attendee@example.com",
        timeZone: "Europe/London",
        meetingUrl: "short(https://video.test/abc)",
        cancelLink:
          "short(https://cal.test/booking/booking-uid?cancel=true&cancelledBy=attendee@example.com)",
      })
    );
    expect(WorkflowOptOutService.addOptOutMessage).toHaveBeenCalledWith("text:Hi {ATTENDEE}", "fr");
    expect(scheduleSmsOrFallbackEmail).toHaveBeenCalledWith({
      twilioData: {
        phoneNumber: "+15550000001",
        body: "text:Hi {ATTENDEE}",
        scheduledDate,
        sender: "",
        bodyWithoutOptOut: "text:Hi {ATTENDEE} [opt-out]",
        bookingUid: "booking-uid",
        userId: 11,
        teamId: 12,
      },
      fallbackData: {
        email: "attendee@example.com",
        t: expect.any(Function),
        replyTo: "organizer@example.com",
        workflowStepId: 31,
      },
      creditCheckFn: expect.any(Function),
    });
    expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { scheduled: true, referenceId: "SM123" },
    });
  });

  it("uses the reminder template and no email fallback for SMS_NUMBER steps without a body", async () => {
    const reminder = buildReminder();
    reminder.workflowStep = {
      ...reminder.workflowStep!,
      action: WorkflowActions.SMS_NUMBER,
      reminderBody: null,
      template: WorkflowTemplates.REMINDER,
    };
    prismaMock.workflowReminder.findMany.mockResolvedValue([reminder] as never);

    await callHandler();

    expect(customTemplate).not.toHaveBeenCalled();
    expect(smsReminderTemplate).toHaveBeenCalledWith(
      false,
      "de",
      WorkflowActions.SMS_NUMBER,
      "HH:mm",
      "2030-01-01T12:00:00.000Z",
      "Intro call",
      "America/New_York",
      "Attendee",
      ""
    );
    expect(scheduleSmsOrFallbackEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        twilioData: expect.objectContaining({ phoneNumber: "+15550000002", body: "Reminder SMS" }),
        fallbackData: undefined,
      })
    );
  });

  it("uses the seat attendee for seated bookings", async () => {
    getByReferenceUidWithAttendeeDetails.mockResolvedValue({
      attendee: { email: "seat@example.com", name: "Seat", phoneNumber: "+15550000009", locale: "ja" },
    });
    prismaMock.workflowReminder.findMany.mockResolvedValue([
      buildReminder({ seatReferenceId: "seat-1" }),
    ] as never);

    await callHandler();

    expect(getByReferenceUidWithAttendeeDetails).toHaveBeenCalledWith("seat-1");
    expect(scheduleSmsOrFallbackEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        twilioData: expect.objectContaining({ phoneNumber: "+15550000009" }),
        fallbackData: expect.objectContaining({ email: "seat@example.com" }),
      })
    );
  });

  it("deletes the reminder when the SMS fell back to an email", async () => {
    vi.mocked(scheduleSmsOrFallbackEmail).mockResolvedValue({ emailReminderId: 99 });
    prismaMock.workflowReminder.findMany.mockResolvedValue([buildReminder()] as never);

    await callHandler();

    expect(prismaMock.workflowReminder.delete).toHaveBeenCalledWith({ where: { id: 1 } });
    expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
  });

  it("does nothing when the notification has neither sid nor email reminder", async () => {
    vi.mocked(scheduleSmsOrFallbackEmail).mockResolvedValue({});
    prismaMock.workflowReminder.findMany.mockResolvedValue([buildReminder()] as never);

    await callHandler();

    expect(prismaMock.workflowReminder.delete).not.toHaveBeenCalled();
    expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
  });

  it("increments the retry count when nothing was scheduled", async () => {
    vi.mocked(scheduleSmsOrFallbackEmail).mockResolvedValue(undefined);
    prismaMock.workflowReminder.findMany.mockResolvedValue([buildReminder()] as never);

    await callHandler();

    expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { retryCount: 2 },
    });
  });

  it("increments the retry count and logs when scheduling throws", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.mocked(scheduleSmsOrFallbackEmail).mockRejectedValue(new Error("twilio down"));
    prismaMock.workflowReminder.findMany.mockResolvedValue([
      buildReminder({ id: 1 }),
      buildReminder({ id: 2, retryCount: 0 }),
    ] as never);

    const res = await callHandler();

    expect(res).toEqual({ body: { message: "SMS scheduled" }, status: 200 });
    expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { retryCount: 2 },
    });
    expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { retryCount: 1 },
    });
    expect(logSpy).toHaveBeenCalledWith("Error scheduling SMS with error Error: twilio down");
    logSpy.mockRestore();
  });

  it("skips reminders without a workflow step or booking", async () => {
    prismaMock.workflowReminder.findMany.mockResolvedValue([
      buildReminder({ workflowStep: null }),
      buildReminder({ booking: null }),
    ] as never);

    const res = await callHandler();

    expect(res).toEqual({ body: { message: "SMS scheduled" }, status: 200 });
    expect(scheduleSmsOrFallbackEmail).not.toHaveBeenCalled();
    expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
  });

  it("does not send when there is no message or phone number", async () => {
    const noMessage = buildReminder({ id: 1 });
    noMessage.workflowStep = {
      ...noMessage.workflowStep!,
      reminderBody: null,
      template: WorkflowTemplates.CUSTOM,
    };
    const noPhone = buildReminder({ id: 2 });
    noPhone.booking!.attendees = [{ ...noPhone.booking!.attendees[0], phoneNumber: null }];
    prismaMock.workflowReminder.findMany.mockResolvedValue([noMessage, noPhone] as never);

    await callHandler();

    expect(scheduleSmsOrFallbackEmail).not.toHaveBeenCalled();
    expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
  });
});
