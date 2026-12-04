import { getTranslation } from "@calcom/lib/server/i18n";
import prisma from "@calcom/prisma";
import type { WorkflowActions, WorkflowMethods } from "@calcom/prisma/enums";

import { isAttendeeAction } from "../../lib/actionHelperFunctions";
import { select } from "../../lib/getWorkflowReminders";
import type { scheduleSmsOrFallbackEmail } from "../../lib/reminders/messageDispatcher";
import type { ReminderBooking, ReminderTargetAttendee, ReminderWorkflowStep } from "./reminderCronRunner";

type ScheduledNotification = Awaited<ReturnType<typeof scheduleSmsOrFallbackEmail>>;

const TWO_HOURS_IN_MS = 2 * 60 * 60 * 1000;

export async function findUnscheduledPhoneReminders(
  method: WorkflowMethods,
  extraSelect?: { retryCount: true }
): Promise<unknown[]> {
  return prisma.workflowReminder.findMany({
    where: {
      method,
      scheduled: false,
      scheduledDate: {
        gte: new Date(),
        lte: new Date(Date.now() + TWO_HOURS_IN_MS).toISOString(),
      },
      retryCount: {
        lt: 3, // Don't continue retrying if it's already failed 3 times
      },
    },
    select: { ...select, ...extraSelect },
  });
}

export function getPhoneReminderRecipient({
  step,
  booking,
  targetAttendee,
  numberAction,
  attendeeAction,
}: {
  step: ReminderWorkflowStep;
  booking: ReminderBooking;
  targetAttendee: ReminderTargetAttendee;
  numberAction: WorkflowActions;
  attendeeAction: WorkflowActions;
}) {
  const isAttendeeRecipient = step.action === attendeeAction;
  return {
    sendTo: step.action === numberAction ? step.sendTo : targetAttendee?.phoneNumber,
    userName: isAttendeeRecipient ? targetAttendee?.name || "" : "",
    attendeeName: isAttendeeRecipient ? booking.user?.name : targetAttendee?.name,
    timeZone: isAttendeeRecipient ? targetAttendee?.timeZone : booking.user?.timeZone,
  };
}

export async function getAttendeeEmailFallback(
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  targetAttendee: ReminderTargetAttendee,
  locale: string
) {
  if (!step.action || !isAttendeeAction(step.action)) {
    return undefined;
  }
  return {
    email: targetAttendee?.email,
    t: await getTranslation(locale, "common"),
    replyTo: booking.user?.email ?? "",
    workflowStepId: step.id,
  };
}

export async function updateReminderAfterScheduling(
  reminderId: number,
  scheduledNotification: ScheduledNotification,
  onNotScheduled: () => Promise<unknown>
) {
  if (!scheduledNotification) {
    await onNotScheduled();
    return;
  }
  if (scheduledNotification.sid) {
    await prisma.workflowReminder.update({
      where: {
        id: reminderId,
      },
      data: {
        scheduled: true,
        referenceId: scheduledNotification.sid,
      },
    });
  } else if (scheduledNotification.emailReminderId) {
    await prisma.workflowReminder.delete({
      where: {
        id: reminderId,
      },
    });
  }
}
