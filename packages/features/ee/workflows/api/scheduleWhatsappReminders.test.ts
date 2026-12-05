import process from "node:process";
import { WorkflowActions, WorkflowMethods, WorkflowTemplates } from "@calcom/prisma/enums";
import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prismaMock from "../../../../../tests/libs/__mocks__/prismaMock";
import { getWhatsappTemplateFunction } from "../lib/actionHelperFunctions";
import type { PartialWorkflowReminder } from "../lib/getWorkflowReminders";
import { select } from "../lib/getWorkflowReminders";
import { scheduleSmsOrFallbackEmail } from "../lib/reminders/messageDispatcher";
import { handler } from "./scheduleWhatsappReminders";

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

const { getByReferenceUidWithAttendeeDetails, hasAvailableCredits, templateFunction } = vi.hoisted(() => ({
  getByReferenceUidWithAttendeeDetails: vi.fn(),
  hasAvailableCredits: vi.fn(),
  templateFunction: vi.fn(),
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

vi.mock("../lib/actionHelperFunctions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/actionHelperFunctions")>();
  return { ...actual, getWhatsappTemplateFunction: vi.fn() };
});

vi.mock("../lib/reminders/messageDispatcher", () => ({ scheduleSmsOrFallbackEmail: vi.fn() }));

vi.mock("../lib/reminders/templates/whatsapp/ContentSidMapping", () => ({
  getContentSidForTemplate: vi.fn(() => "HX-content-sid"),
  getContentVariablesForTemplate: vi.fn((variables: Record<string, unknown>) => variables),
}));

type JsonResponse = { body: Record<string, unknown>; status: number };

const CRON_API_KEY = "cron-key";
const scheduledDate = new Date("2030-01-01T10:00:00.000Z");

function buildRequest({ header, query }: { header?: string; query?: string } = {}): NextRequest {
  const url = new URL("https://app.cal.test/api/cron/workflows/scheduleWhatsappReminders");
  if (query) url.searchParams.set("apiKey", query);
  const headers = new Headers();
  if (header) headers.set("authorization", header);
  return { headers, nextUrl: url } as unknown as NextRequest;
}

async function callHandler(req: NextRequest = buildRequest({ header: CRON_API_KEY })) {
  return (await handler(req)) as unknown as JsonResponse;
}

function buildReminder(overrides: Partial<PartialWorkflowReminder> = {}): PartialWorkflowReminder {
  return {
    id: 1,
    isMandatoryReminder: false,
    scheduledDate,
    uuid: "reminder-uuid",
    seatReferenceId: null,
    workflowStep: {
      id: 31,
      action: WorkflowActions.WHATSAPP_ATTENDEE,
      sendTo: "+15550000002",
      reminderBody: null,
      template: WorkflowTemplates.REMINDER,
      sender: null,
      workflow: { userId: 11, teamId: 12 },
    },
    booking: {
      startTime: new Date("2030-01-01T12:00:00.000Z"),
      endTime: new Date("2030-01-01T12:30:00.000Z"),
      location: "Office",
      description: "Notes",
      metadata: {},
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
  } as PartialWorkflowReminder;
}

describe("scheduleWhatsappReminders handler", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_API_KEY = CRON_API_KEY;
    prismaMock.workflowReminder.findMany.mockResolvedValue([]);
    prismaMock.workflowReminder.update.mockResolvedValue({} as never);
    prismaMock.workflowReminder.delete.mockResolvedValue({} as never);
    getByReferenceUidWithAttendeeDetails.mockResolvedValue(null);
    templateFunction.mockReturnValue("WhatsApp reminder");
    vi.mocked(getWhatsappTemplateFunction).mockReturnValue(templateFunction);
    vi.mocked(scheduleSmsOrFallbackEmail).mockResolvedValue({ sid: "WA123" });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("authorization", () => {
    it("returns 401 when the api key does not match", async () => {
      const res = await callHandler(buildRequest({ query: "wrong" }));
      expect(res).toEqual({ body: { message: "Not authenticated" }, status: 401 });
      expect(prismaMock.workflowReminder.findMany).not.toHaveBeenCalled();
    });

    it("accepts the api key from the authorization header", async () => {
      const res = await callHandler(buildRequest({ header: CRON_API_KEY }));
      expect(res).toEqual({ body: { ok: true }, status: 200 });
    });
  });

  it("fetches unscheduled WhatsApp reminders for the next two hours", async () => {
    vi.useFakeTimers({ now: new Date("2030-01-01T09:00:00.000Z"), toFake: ["Date"] });
    try {
      await callHandler();
    } finally {
      vi.useRealTimers();
    }
    expect(prismaMock.workflowReminder.findMany).toHaveBeenCalledWith({
      where: {
        method: WorkflowMethods.WHATSAPP,
        scheduled: false,
        scheduledDate: {
          gte: new Date("2030-01-01T09:00:00.000Z"),
          lte: "2030-01-01T11:00:00.000Z",
        },
        retryCount: { lt: 3 },
      },
      select,
    });
  });

  it("schedules an attendee WhatsApp message and marks the reminder scheduled", async () => {
    prismaMock.workflowReminder.findMany.mockResolvedValue([buildReminder()] as never);

    const res = await callHandler();

    expect(res).toEqual({ body: { message: "WHATSAPP scheduled" }, status: 200 });
    expect(getWhatsappTemplateFunction).toHaveBeenCalledWith(WorkflowTemplates.REMINDER);
    expect(templateFunction).toHaveBeenCalledWith(
      false,
      "de",
      WorkflowActions.WHATSAPP_ATTENDEE,
      "HH:mm",
      "2030-01-01T12:00:00.000Z",
      "Intro call",
      "Europe/London",
      "Organizer",
      "Attendee"
    );
    expect(scheduleSmsOrFallbackEmail).toHaveBeenCalledWith({
      twilioData: {
        phoneNumber: "+15550000001",
        body: "WhatsApp reminder",
        scheduledDate,
        sender: "",
        bookingUid: "booking-uid",
        userId: 11,
        teamId: 12,
        isWhatsapp: true,
        contentSid: "HX-content-sid",
        contentVariables: {
          name: "Attendee",
          attendeeName: "Organizer",
          eventName: "Intro call",
          eventDate: "2030 Jan 1",
          startTime: "12:00",
          timeZone: "Europe/London",
        },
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
      data: { scheduled: true, referenceId: "WA123" },
    });
  });

  it("sends WHATSAPP_NUMBER steps to the configured number without an email fallback", async () => {
    const reminder = buildReminder();
    reminder.workflowStep = { ...reminder.workflowStep!, action: WorkflowActions.WHATSAPP_NUMBER };
    prismaMock.workflowReminder.findMany.mockResolvedValue([reminder] as never);

    await callHandler();

    expect(templateFunction).toHaveBeenCalledWith(
      false,
      "de",
      WorkflowActions.WHATSAPP_NUMBER,
      "HH:mm",
      "2030-01-01T12:00:00.000Z",
      "Intro call",
      "America/New_York",
      "Attendee",
      ""
    );
    expect(scheduleSmsOrFallbackEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        twilioData: expect.objectContaining({ phoneNumber: "+15550000002" }),
        fallbackData: undefined,
      })
    );
  });

  it("uses the seat attendee for seated bookings", async () => {
    getByReferenceUidWithAttendeeDetails.mockResolvedValue({
      attendee: { email: "seat@example.com", name: "Seat", phoneNumber: "+15550000009", timeZone: "UTC" },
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

  it("deletes the reminder when it fell back to an email", async () => {
    vi.mocked(scheduleSmsOrFallbackEmail).mockResolvedValue({ emailReminderId: 99 });
    prismaMock.workflowReminder.findMany.mockResolvedValue([buildReminder()] as never);

    await callHandler();

    expect(prismaMock.workflowReminder.delete).toHaveBeenCalledWith({ where: { id: 1 } });
    expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
  });

  it("deletes the reminder when nothing was scheduled", async () => {
    vi.mocked(scheduleSmsOrFallbackEmail).mockResolvedValue(undefined);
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

  it("logs scheduling errors without touching the reminder and continues", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.mocked(scheduleSmsOrFallbackEmail)
      .mockRejectedValueOnce(new Error("twilio down"))
      .mockResolvedValueOnce({ sid: "WA2" });
    prismaMock.workflowReminder.findMany.mockResolvedValue([
      buildReminder({ id: 1 }),
      buildReminder({ id: 2 }),
    ] as never);

    const res = await callHandler();

    expect(res).toEqual({ body: { message: "WHATSAPP scheduled" }, status: 200 });
    expect(logSpy).toHaveBeenCalledWith("Error scheduling WHATSAPP with error Error: twilio down");
    expect(prismaMock.workflowReminder.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { scheduled: true, referenceId: "WA2" },
    });
    logSpy.mockRestore();
  });

  it("skips reminders without a workflow step or booking", async () => {
    prismaMock.workflowReminder.findMany.mockResolvedValue([
      buildReminder({ workflowStep: null }),
      buildReminder({ booking: null }),
    ] as never);

    await callHandler();

    expect(scheduleSmsOrFallbackEmail).not.toHaveBeenCalled();
  });

  it("does not send when there is no message or phone number", async () => {
    templateFunction.mockReturnValueOnce("");
    const noPhone = buildReminder({ id: 2 });
    noPhone.booking!.attendees = [{ ...noPhone.booking!.attendees[0], phoneNumber: null }];
    prismaMock.workflowReminder.findMany.mockResolvedValue([buildReminder({ id: 1 }), noPhone] as never);

    await callHandler();

    expect(scheduleSmsOrFallbackEmail).not.toHaveBeenCalled();
  });
});
