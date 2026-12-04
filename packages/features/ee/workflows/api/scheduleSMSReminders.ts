/* Schedule any workflow reminder that falls within the next 2 hours for SMS */

import dayjs from "@calcom/dayjs";
import { bulkShortenLinks } from "@calcom/ee/workflows/lib/reminders/utils";
import { getCalEventResponses } from "@calcom/features/bookings/lib/getCalEventResponses";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import { scheduleSmsOrFallbackEmail } from "@calcom/features/ee/workflows/lib/reminders/messageDispatcher";
import { getTimeFormatStringFromUserTimeFormat } from "@calcom/lib/timeFormat";
import prisma from "@calcom/prisma";
import { WorkflowActions, WorkflowMethods, WorkflowTemplates } from "@calcom/prisma/enums";
import { bookingMetadataSchema } from "@calcom/prisma/zod-utils";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { getSenderId } from "../lib/alphanumericSenderIdSupport";
import type { PartialWorkflowReminder } from "../lib/getWorkflowReminders";
import { getWorkflowRecipientEmail, select } from "../lib/getWorkflowReminders";
import type { VariablesType } from "../lib/reminders/templates/customTemplate";
import customTemplate from "../lib/reminders/templates/customTemplate";
import smsReminderTemplate from "../lib/reminders/templates/smsReminderTemplate";
import { WorkflowOptOutService } from "../lib/service/workflowOptOutService";
import {
  findUnscheduledPhoneReminders,
  getAttendeeEmailFallback,
  getPhoneReminderRecipient,
  updateReminderAfterScheduling,
} from "./lib/phoneReminderHelpers";
import type { ReminderBooking, ReminderTargetAttendee, ReminderWorkflowStep } from "./lib/reminderCronRunner";
import { getReminderBookerUrl, getReminderTargetAttendee, runReminderCron } from "./lib/reminderCronRunner";

type SmsReminder = PartialWorkflowReminder & { retryCount: number };

type SmsMessageContext = {
  targetAttendee: ReminderTargetAttendee;
  timeZone?: string;
  locale?: string | null;
  attendeeName?: string | null;
  userName: string;
};

export async function handler(req: NextRequest) {
  return runReminderCron<SmsReminder>(req, {
    //find all unscheduled SMS reminders
    fetchReminders: async () =>
      (await findUnscheduledPhoneReminders(WorkflowMethods.SMS, {
        ...select,
        retryCount: true,
      })) as SmsReminder[],
    emptyResponse: () => NextResponse.json({ ok: true }),
    processReminder: processSmsReminder,
    successResponse: () => NextResponse.json({ message: "SMS scheduled" }, { status: 200 }),
  });
}

async function processSmsReminder(reminder: SmsReminder) {
  const { workflowStep, booking } = reminder;
  if (!workflowStep || !booking) {
    return;
  }
  const userId = workflowStep.workflow.userId;
  const teamId = workflowStep.workflow.teamId;

  try {
    await scheduleSmsReminder(reminder, workflowStep, booking, { userId, teamId });
  } catch (error) {
    await incrementRetryCount(reminder);
    console.log(`Error scheduling SMS with error ${error}`);
  }
}

function incrementRetryCount(reminder: SmsReminder) {
  return prisma.workflowReminder.update({
    where: {
      id: reminder.id,
    },
    data: {
      retryCount: reminder.retryCount + 1,
    },
  });
}

async function scheduleSmsReminder(
  reminder: SmsReminder,
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  owner: { userId?: number; teamId?: number }
) {
  const targetAttendee = await getReminderTargetAttendee(booking, reminder.seatReferenceId);

  const { sendTo, userName, attendeeName, timeZone } = getPhoneReminderRecipient({
    step,
    booking,
    targetAttendee,
    numberAction: WorkflowActions.SMS_NUMBER,
    attendeeAction: WorkflowActions.SMS_ATTENDEE,
  });

  const senderID = getSenderId(sendTo, step.sender);

  const locale =
    step.action === WorkflowActions.EMAIL_ATTENDEE || step.action === WorkflowActions.SMS_ATTENDEE
      ? targetAttendee?.locale
      : booking.user?.locale;

  const message = await buildSmsMessage(step, booking, {
    targetAttendee,
    timeZone,
    locale,
    attendeeName,
    userName,
  });

  if (!message?.length || !sendTo) {
    return;
  }

  const smsMessageWithoutOptOut = await WorkflowOptOutService.addOptOutMessage(message, locale || "en");

  const creditService = new CreditService();

  const scheduledNotification = await scheduleSmsOrFallbackEmail({
    twilioData: {
      phoneNumber: sendTo,
      body: message,
      scheduledDate: reminder.scheduledDate,
      sender: senderID,
      bodyWithoutOptOut: smsMessageWithoutOptOut,
      bookingUid: booking.uid,
      userId: owner.userId,
      teamId: owner.teamId,
    },
    fallbackData: await getAttendeeEmailFallback(step, booking, targetAttendee, locale || "en"),
    creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
  });

  await updateReminderAfterScheduling(reminder.id, scheduledNotification, () =>
    incrementRetryCount(reminder)
  );
}

async function buildSmsMessage(
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  context: SmsMessageContext
): Promise<string | null> {
  if (step.reminderBody) {
    return buildCustomSmsMessage(step.reminderBody, step, booking, context);
  }
  if (step.template === WorkflowTemplates.REMINDER) {
    return smsReminderTemplate(
      false,
      booking.user?.locale || "en",
      step.action,
      getTimeFormatStringFromUserTimeFormat(booking.user?.timeFormat),
      booking.startTime.toISOString() || "",
      booking.eventType?.title || "",
      context.timeZone || "",
      context.attendeeName || "",
      context.userName
    );
  }
  return null;
}

async function buildCustomSmsMessage(
  reminderBody: string,
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  { targetAttendee, timeZone, locale }: SmsMessageContext
) {
  const { responses } = getCalEventResponses({
    bookingFields: booking.eventType?.bookingFields ?? null,
    booking,
  });

  const bookerUrl = await getReminderBookerUrl(booking);

  const recipientEmail = getWorkflowRecipientEmail({
    action: step.action || WorkflowActions.SMS_NUMBER,
    attendeeEmail: targetAttendee?.email,
    organizerEmail: booking.user?.email,
  });

  const urls = {
    meetingUrl: bookingMetadataSchema.parse(booking.metadata || {})?.videoCallUrl || "",
    cancelLink: `${bookerUrl}/booking/${booking.uid}?cancel=true${
      recipientEmail ? `&cancelledBy=${recipientEmail}` : ""
    }`,
    rescheduleLink: `${bookerUrl}/reschedule/${booking.uid}${
      recipientEmail ? `?rescheduledBy=${recipientEmail}` : ""
    }`,
  };

  const [{ shortLink: meetingUrl }, { shortLink: cancelLink }, { shortLink: rescheduleLink }] =
    await bulkShortenLinks([urls.meetingUrl, urls.cancelLink, urls.rescheduleLink]);

  const variables: VariablesType = {
    eventName: booking.eventType?.title,
    organizerName: booking.user?.name || "",
    attendeeName: targetAttendee?.name,
    attendeeEmail: targetAttendee?.email,
    eventDate: dayjs(booking.startTime).tz(timeZone),
    eventEndTime: dayjs(booking.endTime).tz(timeZone),
    timeZone: timeZone,
    location: booking.location || "",
    additionalNotes: booking.description,
    responses: responses,
    meetingUrl,
    cancelLink,
    rescheduleLink,
    attendeeTimezone: targetAttendee?.timeZone,
    eventTimeInAttendeeTimezone: dayjs(booking.startTime).tz(targetAttendee?.timeZone),
    eventEndTimeInAttendeeTimezone: dayjs(booking.endTime).tz(targetAttendee?.timeZone),
  };
  const customMessage = customTemplate(
    reminderBody,
    variables,
    locale || "en",
    getTimeFormatStringFromUserTimeFormat(booking.user?.timeFormat)
  );
  return customMessage.text;
}
