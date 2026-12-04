/* Schedule any workflow reminder that falls within the next 2 hours for WHATSAPP */

import dayjs from "@calcom/dayjs";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import { getTimeFormatStringFromUserTimeFormat } from "@calcom/lib/timeFormat";
import prisma from "@calcom/prisma";
import { WorkflowActions, WorkflowMethods } from "@calcom/prisma/enums";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { getWhatsappTemplateFunction } from "../lib/actionHelperFunctions";
import type { PartialWorkflowReminder } from "../lib/getWorkflowReminders";
import { select } from "../lib/getWorkflowReminders";
import { scheduleSmsOrFallbackEmail } from "../lib/reminders/messageDispatcher";
import {
  getContentSidForTemplate,
  getContentVariablesForTemplate,
} from "../lib/reminders/templates/whatsapp/ContentSidMapping";
import {
  findUnscheduledPhoneReminders,
  getAttendeeEmailFallback,
  getPhoneReminderRecipient,
  updateReminderAfterScheduling,
} from "./lib/phoneReminderHelpers";
import type { ReminderBooking, ReminderWorkflowStep } from "./lib/reminderCronRunner";
import { getReminderTargetAttendee, runReminderCron } from "./lib/reminderCronRunner";

export async function handler(req: NextRequest) {
  return runReminderCron<PartialWorkflowReminder>(req, {
    //find all unscheduled WHATSAPP reminders
    fetchReminders: async () =>
      (await findUnscheduledPhoneReminders(WorkflowMethods.WHATSAPP, select)) as PartialWorkflowReminder[],
    emptyResponse: () => NextResponse.json({ ok: true }),
    processReminder: processWhatsappReminder,
    successResponse: () => NextResponse.json({ message: "WHATSAPP scheduled" }, { status: 200 }),
  });
}

async function processWhatsappReminder(reminder: PartialWorkflowReminder) {
  const { workflowStep, booking } = reminder;
  if (!workflowStep || !booking) {
    return;
  }
  const userId = workflowStep.workflow.userId;
  const teamId = workflowStep.workflow.teamId;

  try {
    await scheduleWhatsappReminder(reminder, workflowStep, booking, { userId, teamId });
  } catch (error) {
    console.log(`Error scheduling WHATSAPP with error ${error}`);
  }
}

async function scheduleWhatsappReminder(
  reminder: PartialWorkflowReminder,
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  owner: { userId?: number; teamId?: number }
) {
  const targetAttendee = await getReminderTargetAttendee(booking, reminder.seatReferenceId);

  const { sendTo, userName, attendeeName, timeZone } = getPhoneReminderRecipient({
    step,
    booking,
    targetAttendee,
    numberAction: WorkflowActions.WHATSAPP_NUMBER,
    attendeeAction: WorkflowActions.WHATSAPP_ATTENDEE,
  });

  const startTime = booking.startTime.toISOString();
  const locale = booking.user?.locale || "en";
  const timeFormat = getTimeFormatStringFromUserTimeFormat(booking.user?.timeFormat);

  const templateFunction = getWhatsappTemplateFunction(step.template);
  const contentSid = getContentSidForTemplate(step.template);
  const contentVariables = getContentVariablesForTemplate({
    name: userName,
    attendeeName: attendeeName || "",
    eventName: booking.eventType?.title,
    eventDate: dayjs(startTime).tz(timeZone).locale(locale).format("YYYY MMM D"),
    startTime: dayjs(startTime)
      .tz(timeZone)
      .locale(locale)
      .format(timeFormat || "h:mma"),
    timeZone,
  });
  const message = templateFunction(
    false,
    booking.user?.locale || "en",
    step.action,
    timeFormat,
    startTime || "",
    booking.eventType?.title || "",
    timeZone || "",
    attendeeName || "",
    userName
  );

  if (!message?.length || !sendTo) {
    return;
  }

  const creditService = new CreditService();

  const scheduledNotification = await scheduleSmsOrFallbackEmail({
    twilioData: {
      phoneNumber: sendTo,
      body: message,
      scheduledDate: reminder.scheduledDate,
      sender: "",
      bookingUid: booking.uid,
      userId: owner.userId,
      teamId: owner.teamId,
      isWhatsapp: true,
      contentSid,
      contentVariables,
    },
    fallbackData: await getAttendeeEmailFallback(
      step,
      booking,
      targetAttendee,
      targetAttendee?.locale || "en"
    ),
    creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
  });

  await updateReminderAfterScheduling(reminder.id, scheduledNotification, () =>
    prisma.workflowReminder.delete({
      where: {
        id: reminder.id,
      },
    })
  );
}
