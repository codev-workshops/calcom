import { WorkflowActions, WorkflowMethods } from "@calcom/prisma/enums";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prismaMock from "../../../../../../tests/libs/__mocks__/prismaMock";
import { select } from "../../lib/getWorkflowReminders";
import {
  findUnscheduledPhoneReminders,
  getAttendeeEmailFallback,
  getPhoneReminderRecipient,
  updateReminderAfterScheduling,
} from "./phoneReminderHelpers";
import type { ReminderBooking, ReminderTargetAttendee, ReminderWorkflowStep } from "./reminderCronRunner";

vi.mock("@calcom/lib/server/i18n", () => ({
  getTranslation: vi.fn(async (locale: string) => {
    const t = (key: string) => `${locale}:${key}`;
    return t;
  }),
}));

const booking = {
  user: { name: "Organizer", email: "organizer@example.com", timeZone: "Europe/London" },
} as unknown as ReminderBooking;

const targetAttendee = {
  name: "Attendee",
  email: "attendee@example.com",
  phoneNumber: "+15550000001",
  timeZone: "America/New_York",
} as unknown as ReminderTargetAttendee;

function buildStep(overrides: Partial<ReminderWorkflowStep> = {}): ReminderWorkflowStep {
  return { id: 31, sendTo: "+15550000009", workflow: {}, ...overrides } as ReminderWorkflowStep;
}

describe("phoneReminderHelpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("findUnscheduledPhoneReminders", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2030-01-01T08:00:00.000Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("queries unscheduled reminders of the method within the next two hours with fewer than 3 retries", async () => {
      prismaMock.workflowReminder.findMany.mockResolvedValue([{ id: 1 }] as never);
      await expect(findUnscheduledPhoneReminders(WorkflowMethods.WHATSAPP)).resolves.toEqual([{ id: 1 }]);
      expect(prismaMock.workflowReminder.findMany).toHaveBeenCalledWith({
        where: {
          method: WorkflowMethods.WHATSAPP,
          scheduled: false,
          scheduledDate: {
            gte: new Date("2030-01-01T08:00:00.000Z"),
            lte: "2030-01-01T10:00:00.000Z",
          },
          retryCount: { lt: 3 },
        },
        select,
      });
    });

    it("adds the extra selected fields", async () => {
      prismaMock.workflowReminder.findMany.mockResolvedValue([]);

      await findUnscheduledPhoneReminders(WorkflowMethods.SMS, { retryCount: true });

      expect(prismaMock.workflowReminder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ select: { ...select, retryCount: true } })
      );
    });
  });

  describe("getPhoneReminderRecipient", () => {
    const actions = {
      numberAction: WorkflowActions.SMS_NUMBER,
      attendeeAction: WorkflowActions.SMS_ATTENDEE,
    };

    it("targets the attendee for the attendee action", () => {
      expect(
        getPhoneReminderRecipient({
          step: buildStep({ action: WorkflowActions.SMS_ATTENDEE }),
          booking,
          targetAttendee,
          ...actions,
        })
      ).toEqual({
        sendTo: "+15550000001",
        userName: "Attendee",
        attendeeName: "Organizer",
        timeZone: "America/New_York",
      });
    });

    it("targets the step number for the number action", () => {
      expect(
        getPhoneReminderRecipient({
          step: buildStep({ action: WorkflowActions.SMS_NUMBER }),
          booking,
          targetAttendee,
          ...actions,
        })
      ).toEqual({
        sendTo: "+15550000009",
        userName: "",
        attendeeName: "Attendee",
        timeZone: "Europe/London",
      });
    });

    it("uses an empty user name when the attendee has no name", () => {
      const recipient = getPhoneReminderRecipient({
        step: buildStep({ action: WorkflowActions.SMS_ATTENDEE }),
        booking,
        targetAttendee: { ...targetAttendee, name: "" },
        ...actions,
      });

      expect(recipient.userName).toBe("");
    });
  });

  describe("getAttendeeEmailFallback", () => {
    it("returns undefined for non-attendee actions", async () => {
      await expect(
        getAttendeeEmailFallback(
          buildStep({ action: WorkflowActions.SMS_NUMBER }),
          booking,
          targetAttendee,
          "en"
        )
      ).resolves.toBeUndefined();
    });

    it("returns undefined when the step has no action", async () => {
      await expect(
        getAttendeeEmailFallback(buildStep(), booking, targetAttendee, "en")
      ).resolves.toBeUndefined();
    });

    it("builds email fallback data for attendee actions", async () => {
      const fallback = await getAttendeeEmailFallback(
        buildStep({ action: WorkflowActions.WHATSAPP_ATTENDEE }),
        booking,
        targetAttendee,
        "fr"
      );

      expect(fallback).toEqual({
        email: "attendee@example.com",
        t: expect.any(Function),
        replyTo: "organizer@example.com",
        workflowStepId: 31,
      });
      expect(fallback?.t("key")).toBe("fr:key");
    });

    it("uses an empty reply-to when the organizer has no email", async () => {
      const fallback = await getAttendeeEmailFallback(
        buildStep({ action: WorkflowActions.SMS_ATTENDEE }),
        { ...booking, user: null },
        targetAttendee,
        "en"
      );

      expect(fallback?.replyTo).toBe("");
    });
  });

  describe("updateReminderAfterScheduling", () => {
    it("marks the reminder scheduled with the provider sid", async () => {
      const onNotScheduled = vi.fn();

      await updateReminderAfterScheduling(4, { sid: "SM1" } as never, onNotScheduled);

      expect(prismaMock.workflowReminder.update).toHaveBeenCalledWith({
        where: { id: 4 },
        data: { scheduled: true, referenceId: "SM1" },
      });
      expect(onNotScheduled).not.toHaveBeenCalled();
    });

    it("deletes the reminder when an email fallback was created", async () => {
      await updateReminderAfterScheduling(4, { sid: null, emailReminderId: 8 }, vi.fn());

      expect(prismaMock.workflowReminder.delete).toHaveBeenCalledWith({ where: { id: 4 } });
      expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
    });

    it("does nothing when neither a sid nor an email reminder was returned", async () => {
      await updateReminderAfterScheduling(4, { sid: null, emailReminderId: 0 }, vi.fn());

      expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
      expect(prismaMock.workflowReminder.delete).not.toHaveBeenCalled();
    });

    it("runs the not-scheduled callback when nothing was scheduled", async () => {
      const onNotScheduled = vi.fn(async () => undefined);

      await updateReminderAfterScheduling(4, null, onNotScheduled);

      expect(onNotScheduled).toHaveBeenCalledTimes(1);
      expect(prismaMock.workflowReminder.update).not.toHaveBeenCalled();
      expect(prismaMock.workflowReminder.delete).not.toHaveBeenCalled();
    });
  });
});
