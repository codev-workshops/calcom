import process from "node:process";
import logger from "@calcom/lib/logger";
import { SchedulingType, WorkflowActions, WorkflowTemplates } from "@calcom/prisma/enums";
import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prismaMock from "../../../../../tests/libs/__mocks__/prismaMock";
import type { PartialWorkflowReminder } from "../lib/getWorkflowReminders";
import {
  getAllRemindersToCancel,
  getAllRemindersToDelete,
  getAllUnscheduledReminders,
} from "../lib/getWorkflowReminders";
import { sendOrScheduleWorkflowEmails } from "../lib/reminders/providers/emailProvider";
import {
  cancelScheduledEmail,
  deleteScheduledSend,
  getBatchId,
  sendSendgridMail,
} from "../lib/reminders/providers/sendgridProvider";
import customTemplate from "../lib/reminders/templates/customTemplate";
import emailRatingTemplate from "../lib/reminders/templates/emailRatingTemplate";
import emailReminderTemplate from "../lib/reminders/templates/emailReminderTemplate";
import { handler } from "./scheduleEmailReminders";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}));

vi.mock("uuid", () => ({ v4: () => "generated-uuid" }));

vi.mock("@calcom/lib/logger", () => ({
  default: { error: vi.fn(), getSubLogger: vi.fn(() => ({ error: vi.fn(), debug: vi.fn(), info: vi.fn() })) },
}));

vi.mock("@calcom/lib/server/i18n", () => ({
  getTranslation: vi.fn(async (locale: string) => {
    const t = (key: string) => `${locale}:${key}`;
    return t;
  }),
}));

vi.mock("@calcom/features/bookings/lib/getCalEventResponses", () => ({
  getCalEventResponses: vi.fn(() => ({ responses: { notes: { value: "n" } } })),
}));

vi.mock("@calcom/emails/lib/generateIcsString", () => ({ default: vi.fn(() => "ICS_CONTENT") }));

vi.mock("@calcom/features/ee/organizations/lib/getBookerUrlServer", () => ({
  getBookerBaseUrl: vi.fn(async (orgId: number | null) =>
    orgId ? `https://org${orgId}.cal.test` : "https://cal.test"
  ),
}));

const { getByReferenceUidWithAttendeeDetails } = vi.hoisted(() => ({
  getByReferenceUidWithAttendeeDetails: vi.fn(),
}));
vi.mock("@calcom/features/bookings/repositories/BookingSeatRepository", () => ({
  BookingSeatRepository: class {
    getByReferenceUidWithAttendeeDetails = getByReferenceUidWithAttendeeDetails;
  },
}));

vi.mock("../lib/getWorkflowReminders", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/getWorkflowReminders")>();
  return {
    ...actual,
    getAllRemindersToCancel: vi.fn(),
    getAllRemindersToDelete: vi.fn(),
    getAllUnscheduledReminders: vi.fn(),
  };
});

vi.mock("../lib/reminders/providers/emailProvider", () => ({
  sendOrScheduleWorkflowEmails: vi.fn(),
}));

vi.mock("../lib/reminders/providers/sendgridProvider", () => ({
  cancelScheduledEmail: vi.fn(),
  deleteScheduledSend: vi.fn(),
  getBatchId: vi.fn(),
  sendSendgridMail: vi.fn(),
}));

vi.mock("../lib/reminders/utils", () => ({
  replaceCloakedLinksInHtml: (html: string) => `cloaked(${html})`,
}));

vi.mock("../lib/reminders/templates/customTemplate", () => ({ default: vi.fn() }));

vi.mock("../lib/reminders/templates/emailReminderTemplate", () => ({ default: vi.fn() }));

vi.mock("../lib/reminders/templates/emailRatingTemplate", () => ({ default: vi.fn() }));

type JsonResponse = { body: { message: string }; status: number };

const CRON_API_KEY = "cron-key";

function buildRequest({ header, query }: { header?: string; query?: string } = {}): NextRequest {
  const url = new URL("https://app.cal.test/api/cron/workflows/scheduleEmailReminders");
  if (query) url.searchParams.set("apiKey", query);
  const headers = new Headers();
  if (header) headers.set("authorization", header);
  return { headers, nextUrl: url } as unknown as NextRequest;
}

async function callHandler(req: NextRequest = buildRequest({ header: CRON_API_KEY })) {
  return (await handler(req)) as unknown as JsonResponse;
}

const scheduledDate = new Date("2030-01-01T10:00:00.000Z");

function buildReminder(overrides: Partial<PartialWorkflowReminder> = {}): PartialWorkflowReminder {
  return {
    id: 1,
    isMandatoryReminder: false,
    scheduledDate,
    uuid: "reminder-uuid",
    seatReferenceId: null,
    workflowStep: {
      action: WorkflowActions.EMAIL_ATTENDEE,
      sendTo: "address@example.com",
      reminderBody: "Hello {ATTENDEE}",
      emailSubject: "Subject {EVENT_NAME}",
      template: WorkflowTemplates.CUSTOM,
      sender: "Cal",
      includeCalendarEvent: false,
      workflow: { userId: 11, teamId: undefined },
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
      userPrimaryEmail: "organizer-primary@example.com",
      smsReminderNumber: null,
      title: "Booking title",
      attendees: [
        {
          id: 21,
          email: "attendee@example.com",
          name: "Attendee",
          timeZone: "Europe/London",
          locale: "fr",
          phoneNumber: null,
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
        timeFormat: 12,
        hideBranding: false,
      },
      eventType: {
        slug: "intro",
        title: "Intro call",
        bookingFields: null,
        team: { parentId: undefined, hideBranding: false },
        hosts: [],
        customReplyToEmail: null,
        hideOrganizerEmail: false,
      },
    },
    ...overrides,
  } as PartialWorkflowReminder;
}

describe("scheduleEmailReminders handler", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_API_KEY = CRON_API_KEY;
    delete process.env.SENDGRID_API_KEY;
    delete process.env.SENDGRID_EMAIL;
    vi.mocked(getAllRemindersToDelete).mockResolvedValue([]);
    vi.mocked(getAllRemindersToCancel).mockResolvedValue([]);
    vi.mocked(getAllUnscheduledReminders).mockResolvedValue([]);
    vi.mocked(sendOrScheduleWorkflowEmails).mockResolvedValue(undefined);
    vi.mocked(sendSendgridMail).mockResolvedValue(undefined as never);
    vi.mocked(getBatchId).mockResolvedValue("batch-1");
    getByReferenceUidWithAttendeeDetails.mockResolvedValue(null);
    vi.mocked(customTemplate).mockImplementation((text: string) => ({
      text: `text:${text}`,
      html: `html:${text}`,
    }));
    vi.mocked(emailReminderTemplate).mockImplementation(() => ({
      emailSubject: "Reminder subject",
      emailBody: "Reminder body",
    }));
    vi.mocked(emailRatingTemplate).mockImplementation(() => ({
      emailSubject: "Rating subject",
      emailBody: "Rating body",
    }));
    prismaMock.profile.findFirst.mockResolvedValue(null);
    prismaMock.workflowReminder.update.mockResolvedValue({} as never);
    prismaMock.workflowReminder.updateMany.mockResolvedValue({ count: 0 });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("authorization", () => {
    it("returns 401 when the api key does not match", async () => {
      const res = await callHandler(buildRequest({ header: "wrong" }));
      expect(res).toEqual({ body: { message: "Not authenticated" }, status: 401 });
      expect(getAllUnscheduledReminders).not.toHaveBeenCalled();
    });

    it("returns 401 when no api key is given", async () => {
      const res = await callHandler(buildRequest());
      expect(res.status).toBe(401);
    });

    it("accepts the api key from the query string", async () => {
      const res = await callHandler(buildRequest({ query: CRON_API_KEY }));
      expect(res).toEqual({ body: { message: "No Emails to schedule" }, status: 200 });
    });

    it("prefers the authorization header over the query string", async () => {
      const res = await callHandler(buildRequest({ header: "wrong", query: CRON_API_KEY }));
      expect(res.status).toBe(401);
    });
  });

  describe("cancelled reminders (sendgrid)", () => {
    it("skips cleanup when sendgrid is not configured", async () => {
      await callHandler();
      expect(getAllRemindersToDelete).not.toHaveBeenCalled();
      expect(getAllRemindersToCancel).not.toHaveBeenCalled();
    });

    it("deletes past scheduled sends and clears their reference ids", async () => {
      process.env.SENDGRID_API_KEY = "sg";
      process.env.SENDGRID_EMAIL = "sg@example.com";
      vi.mocked(getAllRemindersToDelete).mockResolvedValue([
        { id: 1, referenceId: "ref-1" },
        { id: 2, referenceId: null },
        { id: 3, referenceId: "ref-3" },
      ]);
      vi.mocked(deleteScheduledSend).mockImplementation(async (ref) => {
        if (ref === "ref-3") throw new Error("boom");
      });

      await callHandler();

      expect(deleteScheduledSend).toHaveBeenCalledTimes(2);
      expect(deleteScheduledSend).toHaveBeenCalledWith("ref-1");
      expect(deleteScheduledSend).toHaveBeenCalledWith("ref-3");
      expect(logger.error).toHaveBeenCalledWith("Error deleting scheduled send (ref: ref-3): Error: boom");
      expect(prismaMock.workflowReminder.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [1, 2, 3] } },
        data: { referenceId: null },
      });
    });

    it("logs and continues when clearing reference ids fails", async () => {
      process.env.SENDGRID_API_KEY = "sg";
      process.env.SENDGRID_EMAIL = "sg@example.com";
      vi.mocked(getAllRemindersToDelete).mockResolvedValue([{ id: 1, referenceId: "ref-1" }]);
      prismaMock.workflowReminder.updateMany.mockRejectedValue(new Error("db down"));

      const res = await callHandler();

      expect(logger.error).toHaveBeenCalledWith("Error updating reminders: Error: db down");
      expect(res.body.message).toBe("No Emails to schedule");
    });

    it("does not update reference ids when nothing was deleted", async () => {
      process.env.SENDGRID_API_KEY = "sg";
      process.env.SENDGRID_EMAIL = "sg@example.com";
      await callHandler();
      expect(prismaMock.workflowReminder.updateMany).not.toHaveBeenCalled();
    });

    it("cancels upcoming cancelled reminders and marks them unscheduled", async () => {
      process.env.SENDGRID_API_KEY = "sg";
      process.env.SENDGRID_EMAIL = "sg@example.com";
      vi.mocked(getAllRemindersToCancel).mockResolvedValue([
        { id: 5, referenceId: "batch-5" },
        { id: 6, referenceId: "batch-6" },
      ]);
      vi.mocked(cancelScheduledEmail).mockImplementation(async (ref) => {
        if (ref === "batch-6") throw new Error("cancel failed");
      });

      await callHandler();

      expect(cancelScheduledEmail).toHaveBeenCalledWith("batch-5");
      expect(cancelScheduledEmail).toHaveBeenCalledWith("batch-6");
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 5 },
        data: { scheduled: false },
      });
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 6 },
        data: { scheduled: false },
      });
      expect(logger.error).toHaveBeenCalledWith("Error cancelling scheduled_sends: Error: cancel failed");
    });
  });

  describe("scheduling unscheduled reminders", () => {
    it("returns early when there is nothing to schedule", async () => {
      const res = await callHandler();
      expect(res).toEqual({ body: { message: "No Emails to schedule" }, status: 200 });
      expect(sendOrScheduleWorkflowEmails).not.toHaveBeenCalled();
    });

    it("skips reminders without a booking but counts them", async () => {
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder({ booking: null })]);
      const res = await callHandler();
      expect(res).toEqual({ body: { message: "1 Emails to schedule" }, status: 200 });
      expect(sendOrScheduleWorkflowEmails).not.toHaveBeenCalled();
      expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
    });

    it("schedules a custom attendee email through the email provider and marks it scheduled", async () => {
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder()]);

      const res = await callHandler();

      expect(res).toEqual({ body: { message: "1 Emails to schedule" }, status: 200 });
      expect(customTemplate).toHaveBeenCalledTimes(3);
      const [, variables, locale, timeFormat, brandingDisabled] = vi.mocked(customTemplate).mock.calls[0];
      expect(locale).toBe("fr");
      expect(timeFormat).toBe("h:mma");
      expect(brandingDisabled).toBe(false);
      expect(variables).toEqual(
        expect.objectContaining({
          eventName: "Intro call",
          organizerName: "Organizer",
          attendeeName: "Attendee",
          attendeeEmail: "attendee@example.com",
          timeZone: "Europe/London",
          location: "Office",
          additionalNotes: "Notes",
          meetingUrl: "https://video.test/abc",
          cancelLink: "https://cal.test/booking/booking-uid?cancel=true&cancelledBy=attendee%40example.com",
          rescheduleLink: "https://cal.test/reschedule/booking-uid?rescheduledBy=attendee%40example.com",
          ratingUrl: "https://cal.test/booking/booking-uid?rating",
          noShowUrl: "https://cal.test/booking/booking-uid?noShow=true",
          attendeeTimezone: "Europe/London",
        })
      );
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith({
        subject: "text:Subject {EVENT_NAME}",
        to: ["attendee@example.com"],
        html: "cloaked(html:Hello {ATTENDEE})",
        attachments: undefined,
        sender: "Cal",
        replyTo: "organizer-primary@example.com",
        referenceUid: "reminder-uuid",
        sendAt: scheduledDate,
      });
      expect(sendSendgridMail).not.toHaveBeenCalled();
      expect(getBatchId).not.toHaveBeenCalled();
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { scheduled: true, referenceId: undefined, uuid: "reminder-uuid" },
      });
    });

    it("uses the organizer's organization for the booker url", async () => {
      prismaMock.profile.findFirst.mockResolvedValue({ organizationId: 77 } as never);
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder()]);

      await callHandler();

      expect(prismaMock.profile.findFirst).toHaveBeenCalledWith({ where: { userId: 11 } });
      const variables = vi.mocked(customTemplate).mock.calls[0][1];
      expect(variables.ratingUrl).toBe("https://org77.cal.test/booking/booking-uid?rating");
    });

    it("generates a uuid when the reminder has none", async () => {
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder({ uuid: null })]);
      await callHandler();
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ referenceUid: "generated-uuid" })
      );
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { scheduled: true, referenceId: undefined, uuid: "generated-uuid" },
      });
    });

    it("schedules through sendgrid with a batch id when sendgrid is configured", async () => {
      process.env.SENDGRID_API_KEY = "sg";
      process.env.SENDGRID_EMAIL = "sg@example.com";
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder()]);

      await callHandler();

      expect(sendSendgridMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: ["attendee@example.com"],
          batchId: "batch-1",
          sendAt: Math.floor(scheduledDate.getTime() / 1000),
        })
      );
      expect(sendOrScheduleWorkflowEmails).not.toHaveBeenCalled();
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { scheduled: true, referenceId: "batch-1", uuid: "reminder-uuid" },
      });
    });

    it("uses the seat attendee for seated bookings", async () => {
      getByReferenceUidWithAttendeeDetails.mockResolvedValue({
        attendee: { email: "seat@example.com", name: "Seat", timeZone: "Asia/Tokyo", locale: "ja" },
      });
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder({ seatReferenceId: "seat-1" })]);

      await callHandler();

      expect(getByReferenceUidWithAttendeeDetails).toHaveBeenCalledWith("seat-1");
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ to: ["seat@example.com"] })
      );
      expect(vi.mocked(customTemplate).mock.calls[0][2]).toBe("ja");
    });

    it("keeps the first attendee when the seat has no attendee", async () => {
      getByReferenceUidWithAttendeeDetails.mockResolvedValue(null);
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder({ seatReferenceId: "seat-1" })]);
      await callHandler();
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ to: ["attendee@example.com"] })
      );
    });

    it("sends host emails to the organizer and matching hosts for collective events", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = { ...reminder.workflowStep!, action: WorkflowActions.EMAIL_HOST };
      reminder.booking!.eventType = {
        ...reminder.booking!.eventType!,
        schedulingType: SchedulingType.COLLECTIVE,
        hosts: [
          {
            user: { email: "attendee@example.com", destinationCalendar: { primaryEmail: "cal@example.com" } },
          },
          { user: { email: "other@example.com" } },
        ],
      };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ to: ["organizer-primary@example.com", "cal@example.com"] })
      );
      const [, variables, locale] = vi.mocked(customTemplate).mock.calls[0];
      expect(locale).toBe("de");
      expect(variables.timeZone).toBe("America/New_York");
      expect(variables.cancelLink).toBe(
        "https://cal.test/booking/booking-uid?cancel=true&cancelledBy=organizer%40example.com"
      );
    });

    it("sends host emails only to the organizer for non-team events", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = { ...reminder.workflowStep!, action: WorkflowActions.EMAIL_HOST };
      reminder.booking!.userPrimaryEmail = null;
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ to: ["organizer@example.com"], replyTo: "organizer@example.com" })
      );
    });

    it("sends email-address steps to the configured address", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = { ...reminder.workflowStep!, action: WorkflowActions.EMAIL_ADDRESS };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);
      await callHandler();
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ to: ["address@example.com"] })
      );
    });

    it("does not send when there is no recipient", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = { ...reminder.workflowStep!, action: WorkflowActions.SMS_ATTENDEE };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);
      await callHandler();
      expect(sendOrScheduleWorkflowEmails).not.toHaveBeenCalled();
      expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
    });

    it("does not send when the subject is empty", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = { ...reminder.workflowStep!, emailSubject: null };
      vi.mocked(customTemplate).mockImplementation((text: string) => ({ text, html: text }));
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);
      await callHandler();
      expect(sendOrScheduleWorkflowEmails).not.toHaveBeenCalled();
    });

    it("does not send when the rendered body text is empty", async () => {
      vi.mocked(customTemplate).mockImplementation((text: string, _v, _l, _f, branding?: boolean) => ({
        text: branding === undefined ? "" : `text:${text}`,
        html: `html:${text}`,
      }));
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder()]);
      await callHandler();
      expect(sendOrScheduleWorkflowEmails).not.toHaveBeenCalled();
    });

    it("uses team branding and custom reply-to settings", async () => {
      const reminder = buildReminder();
      reminder.booking!.eventType = {
        ...reminder.booking!.eventType!,
        team: { hideBranding: true },
        customReplyToEmail: "reply@example.com",
      };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      expect(vi.mocked(customTemplate).mock.calls[0][4]).toBe(true);
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ replyTo: "reply@example.com" })
      );
    });

    it("omits reply-to when the organizer email is hidden", async () => {
      const reminder = buildReminder();
      reminder.booking!.eventType = { ...reminder.booking!.eventType!, hideOrganizerEmail: true };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      const mailData = vi.mocked(sendOrScheduleWorkflowEmails).mock.calls[0][0];
      expect(mailData).not.toHaveProperty("replyTo");
    });

    it("renders the reminder template when the step has no body and attaches the calendar event", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = {
        ...reminder.workflowStep!,
        reminderBody: null,
        template: WorkflowTemplates.REMINDER,
        includeCalendarEvent: true,
      };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      expect(customTemplate).not.toHaveBeenCalled();
      expect(emailReminderTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          isEditingMode: false,
          locale: "de",
          action: WorkflowActions.EMAIL_ATTENDEE,
          timeFormat: "h:mma",
          startTime: "2030-01-01T12:00:00.000Z",
          endTime: "2030-01-01T12:30:00.000Z",
          eventName: "Intro call",
          timeZone: "Europe/London",
          location: "Office",
          meetingUrl: "https://video.test/abc",
          otherPerson: "Organizer",
          name: "Attendee",
          isBrandingDisabled: false,
        })
      );
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: "Reminder subject",
          html: "cloaked(Reminder body)",
          attachments: [
            {
              content: "ICS_CONTENT",
              filename: "event.ics",
              contentType: "text/calendar; charset=UTF-8; method=REQUEST",
              disposition: "attachment",
            },
          ],
        })
      );
    });

    it("renders the rating template when the step has no body", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = {
        ...reminder.workflowStep!,
        reminderBody: null,
        template: WorkflowTemplates.RATING,
      };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      expect(emailRatingTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          isEditingMode: true,
          locale: "de",
          action: WorkflowActions.EMAIL_ATTENDEE,
          eventName: "Intro call",
          timeZone: "Europe/London",
          organizer: "Organizer",
          name: "Attendee",
          ratingUrl: "https://cal.test/booking/booking-uid?rating",
          noShowUrl: "https://cal.test/booking/booking-uid?noShow=true",
        })
      );
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({ subject: "Rating subject", html: "cloaked(Rating body)" })
      );
    });

    it("uses the step subject with a raw body for other templates without a body", async () => {
      const reminder = buildReminder();
      reminder.workflowStep = {
        ...reminder.workflowStep!,
        reminderBody: null,
        template: WorkflowTemplates.CUSTOM,
      };
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: "Subject {EVENT_NAME}",
          html: 'cloaked(<body style="white-space: pre-wrap;"></body>)',
        })
      );
    });

    it("schedules mandatory reminders to the attendee with the reminder template", async () => {
      const reminder = buildReminder({ isMandatoryReminder: true, workflowStep: null });
      reminder.booking!.userPrimaryEmail = "";
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([reminder]);

      await callHandler();

      expect(emailReminderTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          action: WorkflowActions.EMAIL_ATTENDEE,
          locale: "de",
          timeZone: "Europe/London",
          otherPerson: "Organizer",
          name: "Attendee",
        })
      );
      expect(sendOrScheduleWorkflowEmails).toHaveBeenCalledWith({
        subject: "Reminder subject",
        to: ["attendee@example.com"],
        html: "cloaked(Reminder body)",
        sender: undefined,
        replyTo: "organizer@example.com",
        sendAt: scheduledDate,
        referenceUid: "reminder-uuid",
      });
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { scheduled: true, referenceId: undefined, uuid: "reminder-uuid" },
      });
    });

    it("schedules mandatory reminders through sendgrid when configured", async () => {
      process.env.SENDGRID_API_KEY = "sg";
      process.env.SENDGRID_EMAIL = "sg@example.com";
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([
        buildReminder({ isMandatoryReminder: true, workflowStep: null }),
      ]);

      await callHandler();

      expect(sendSendgridMail).toHaveBeenCalledWith(
        expect.objectContaining({ batchId: "batch-1", sendAt: Math.floor(scheduledDate.getTime() / 1000) })
      );
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { scheduled: true, referenceId: "batch-1", uuid: "reminder-uuid" },
      });
    });

    it("skips non-mandatory reminders without a workflow step", async () => {
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder({ workflowStep: null })]);
      await callHandler();
      expect(sendOrScheduleWorkflowEmails).not.toHaveBeenCalled();
      expect(emailReminderTemplate).not.toHaveBeenCalled();
    });

    it("logs scheduling errors and continues with the next reminder", async () => {
      prismaMock.workflowReminder.update.mockRejectedValueOnce(new Error("update failed"));
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([
        buildReminder({ id: 1 }),
        buildReminder({ id: 2, isMandatoryReminder: true }),
      ]);

      const res = await callHandler();

      expect(res).toEqual({ body: { message: "2 Emails to schedule" }, status: 200 });
      expect(logger.error).toHaveBeenCalledWith("Error scheduling Email with error Error: update failed", {
        reminderId: 1,
        scheduledDate,
        isMandatoryReminder: false,
        workflowStepId: undefined,
        bookingUid: "booking-uid",
        fullError: expect.any(String),
      });
      expect(prismaMock.workflowReminder.update).toHaveBeenCalledTimes(2);
      expect(prismaMock.workflowReminder.update).toHaveBeenLastCalledWith({
        where: { id: 2 },
        data: { scheduled: true, referenceId: undefined, uuid: "reminder-uuid" },
      });
    });

    it("logs mandatory reminder scheduling errors", async () => {
      vi.mocked(emailReminderTemplate).mockImplementationOnce(() => {
        throw new Error("template failed");
      });
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([
        buildReminder({ isMandatoryReminder: true, workflowStep: null }),
      ]);

      const res = await callHandler();

      expect(res.status).toBe(200);
      expect(logger.error).toHaveBeenCalledWith(
        "Error scheduling Email with error Error: template failed",
        expect.objectContaining({ reminderId: 1, isMandatoryReminder: true })
      );
    });

    it("logs failed sends after scheduling all reminders", async () => {
      vi.mocked(sendOrScheduleWorkflowEmails).mockRejectedValue(new Error("smtp down"));
      vi.mocked(getAllUnscheduledReminders).mockResolvedValue([buildReminder()]);

      const res = await callHandler();

      expect(res.status).toBe(200);
      expect(prismaMock.workflowReminder.update).toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith("Email sending failed", new Error("smtp down"));
    });
  });
});
