/**
 * @deprecated use smtp with tasker instead
 */

import process from "node:process";
import dayjs from "@calcom/dayjs";
import generateIcsString from "@calcom/emails/lib/generateIcsString";
import { getCalEventResponses } from "@calcom/features/bookings/lib/getCalEventResponses";
import logger from "@calcom/lib/logger";
import { safeStringify } from "@calcom/lib/safeStringify";
import { getTranslation } from "@calcom/lib/server/i18n";
import { getTimeFormatStringFromUserTimeFormat } from "@calcom/lib/timeFormat";
import prisma from "@calcom/prisma";
import { SchedulingType, WorkflowActions, WorkflowTemplates } from "@calcom/prisma/enums";
import { bookingMetadataSchema } from "@calcom/prisma/zod-utils";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { v4 as uuidv4 } from "uuid";
import type { PartialWorkflowReminder } from "../lib/getWorkflowReminders";
import {
  getAllRemindersToCancel,
  getAllRemindersToDelete,
  getAllUnscheduledReminders,
  getWorkflowRecipientEmail,
} from "../lib/getWorkflowReminders";
import { sendOrScheduleWorkflowEmails } from "../lib/reminders/providers/emailProvider";
import {
  cancelScheduledEmail,
  deleteScheduledSend,
  getBatchId,
  sendSendgridMail,
} from "../lib/reminders/providers/sendgridProvider";
import type { VariablesType } from "../lib/reminders/templates/customTemplate";
import customTemplate from "../lib/reminders/templates/customTemplate";
import emailRatingTemplate from "../lib/reminders/templates/emailRatingTemplate";
import emailReminderTemplate from "../lib/reminders/templates/emailReminderTemplate";
import { replaceCloakedLinksInHtml } from "../lib/reminders/utils";
import type { ReminderBooking, ReminderTargetAttendee, ReminderWorkflowStep } from "./lib/reminderCronRunner";
import { getReminderBookerUrl, getReminderTargetAttendee, runReminderCron } from "./lib/reminderCronRunner";

type EmailContent = { emailSubject: string; emailBody: string };

type EmailCronContext = {
  isSendgridEnabled: boolean;
  sendEmailPromises: Promise<unknown>[];
};

type EmailReminderArgs = {
  reminder: PartialWorkflowReminder;
  booking: ReminderBooking;
  targetAttendee: ReminderTargetAttendee;
  referenceUid: string;
};

type EmailRecipientContext = {
  name?: string | null;
  attendeeName?: string | null;
  timeZone?: string;
  locale?: string | null;
};

type ReminderMailData = Omit<Parameters<typeof sendOrScheduleWorkflowEmails>[0], "sendAt" | "referenceUid">;

export async function handler(req: NextRequest) {
  const isSendgridEnabled = !!(process.env.SENDGRID_API_KEY && process.env.SENDGRID_EMAIL);
  // schedule all unscheduled reminders within the next 72 hours
  const context: EmailCronContext = { isSendgridEnabled, sendEmailPromises: [] };

  return runReminderCron(req, {
    beforeFetch: async () => {
      if (isSendgridEnabled) {
        await deletePastCancelledReminders();
        await cancelRemindersOfCancelledBookings();
      }
    },
    fetchReminders: getAllUnscheduledReminders,
    emptyResponse: () => NextResponse.json({ message: "No Emails to schedule" }, { status: 200 }),
    processReminder: (reminder) => scheduleEmailReminder(reminder, context),
    afterProcessing: () => logFailedEmailSends(context.sendEmailPromises),
    successResponse: (reminders) =>
      NextResponse.json({ message: `${reminders.length} Emails to schedule` }, { status: 200 }),
  });
}

async function deletePastCancelledReminders() {
  const remindersToDelete: { referenceId: string | null; id: number }[] = await getAllRemindersToDelete();

  const reminderIds: number[] = [];
  const handlePastCancelledReminders = remindersToDelete.map(async (reminder) => {
    reminderIds.push(reminder.id);
    try {
      if (reminder.referenceId) {
        await deleteScheduledSend(reminder.referenceId);
      }
    } catch (err) {
      logger.error(`Error deleting scheduled send (ref: ${reminder.referenceId}): ${err}`);
    }
  });

  await Promise.allSettled(handlePastCancelledReminders);

  if (reminderIds.length > 0) {
    try {
      await prisma.workflowReminder.updateMany({
        where: {
          id: {
            in: reminderIds,
          },
        },
        data: { referenceId: null },
      });
    } catch (err) {
      logger.error(`Error updating reminders: ${err}`);
    }
  }
}

//cancel reminders for cancelled/rescheduled bookings that are scheduled within the next hour
async function cancelRemindersOfCancelledBookings() {
  const remindersToCancel: { referenceId: string | null; id: number }[] = await getAllRemindersToCancel();

  const cancelUpdatePromises: Promise<unknown>[] = [];

  for (const reminder of remindersToCancel) {
    const cancelPromise = cancelScheduledEmail(reminder.referenceId);

    const updatePromise = prisma.workflowReminder.update({
      where: {
        id: reminder.id,
      },
      data: {
        scheduled: false, // to know which reminder already got cancelled (to avoid error from cancelling the same reminders again)
      },
    });

    cancelUpdatePromises.push(cancelPromise, updatePromise);
  }

  const results = await Promise.allSettled(cancelUpdatePromises);
  results.forEach((result) => {
    if (result.status === "rejected") {
      logger.error(`Error cancelling scheduled_sends: ${result.reason}`);
    }
  });
}

async function logFailedEmailSends(sendEmailPromises: Promise<unknown>[]) {
  const sendResults = await Promise.allSettled(sendEmailPromises);
  sendResults.forEach((result) => {
    if (result.status === "rejected") {
      logger.error("Email sending failed", result.reason);
    }
  });
}

async function scheduleEmailReminder(reminder: PartialWorkflowReminder, context: EmailCronContext) {
  const { booking, workflowStep } = reminder;
  if (!booking) {
    return;
  }
  const referenceUid = reminder.uuid ?? uuidv4();

  const targetAttendee = await getReminderTargetAttendee(booking, reminder.seatReferenceId);
  const args: EmailReminderArgs = { reminder, booking, targetAttendee, referenceUid };

  if (!reminder.isMandatoryReminder && workflowStep) {
    await logEmailSchedulingError(reminder, () => scheduleWorkflowStepEmail(args, workflowStep, context));
  } else if (reminder.isMandatoryReminder) {
    await logEmailSchedulingError(reminder, () => scheduleMandatoryReminderEmail(args, context));
  }
}

async function logEmailSchedulingError(reminder: PartialWorkflowReminder, schedule: () => Promise<void>) {
  try {
    await schedule();
  } catch (error) {
    logger.error(`Error scheduling Email with error ${error}`, {
      reminderId: reminder.id,
      scheduledDate: reminder.scheduledDate,
      isMandatoryReminder: reminder.isMandatoryReminder,
      workflowStepId: reminder?.workflowStep?.id,
      bookingUid: reminder.booking?.uid,
      fullError: safeStringify(error),
    });
  }
}

async function scheduleWorkflowStepEmail(
  args: EmailReminderArgs,
  step: ReminderWorkflowStep,
  context: EmailCronContext
) {
  const { booking, targetAttendee } = args;
  const sendTo = getWorkflowStepRecipients(step, booking, targetAttendee);

  const isAttendeeEmail = step.action === WorkflowActions.EMAIL_ATTENDEE;
  const recipient: EmailRecipientContext = {
    name: isAttendeeEmail ? targetAttendee?.name : booking.user?.name,
    attendeeName: isAttendeeEmail ? booking.user?.name : targetAttendee?.name,
    timeZone: isAttendeeEmail ? targetAttendee?.timeZone : booking.user?.timeZone,
    locale:
      isAttendeeEmail || step.action === WorkflowActions.SMS_ATTENDEE
        ? targetAttendee?.locale
        : booking.user?.locale,
  };

  const { emailContent, emailBodyEmpty } = await buildWorkflowStepEmailContent(
    step,
    booking,
    targetAttendee,
    recipient
  );

  if (emailContent.emailSubject.length === 0 || emailBodyEmpty || !sendTo) {
    return;
  }

  const batchId = context.isSendgridEnabled ? await getBatchId() : undefined;

  const event = await buildCalendarEvent(booking);

  const mailData = {
    subject: emailContent.emailSubject,
    to: Array.isArray(sendTo) ? sendTo : [sendTo],
    html: replaceCloakedLinksInHtml(emailContent.emailBody),
    attachments: step.includeCalendarEvent
      ? [
          {
            content: generateIcsString({ event, status: "CONFIRMED" }) || "",
            filename: "event.ics",
            contentType: "text/calendar; charset=UTF-8; method=REQUEST",
            disposition: "attachment",
          },
        ]
      : undefined,
    sender: step.sender,
    ...(!booking.eventType?.hideOrganizerEmail && {
      replyTo: booking.eventType?.customReplyToEmail ?? booking.userPrimaryEmail ?? booking.user?.email,
    }),
  };

  await dispatchReminderEmail(args, mailData, batchId, context);
}

function getWorkflowStepRecipients(
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  targetAttendee: ReminderTargetAttendee
): string | string[] | null | undefined {
  switch (step.action) {
    case WorkflowActions.EMAIL_HOST:
      return getHostRecipients(booking);
    case WorkflowActions.EMAIL_ATTENDEE:
      return targetAttendee?.email;
    case WorkflowActions.EMAIL_ADDRESS:
      return step.sendTo;
    default:
      return undefined;
  }
}

function getHostRecipients(booking: ReminderBooking) {
  const sendTo = booking.userPrimaryEmail ?? booking.user?.email;
  const hosts = booking.eventType?.hosts
    ?.filter((host) => booking.attendees.some((attendee) => attendee.email === host.user.email))
    .map(({ user }) => user.destinationCalendar?.primaryEmail ?? user.email);
  const schedulingType = booking.eventType?.schedulingType;

  if (
    hosts &&
    (schedulingType === SchedulingType.COLLECTIVE || schedulingType === SchedulingType.ROUND_ROBIN)
  ) {
    return sendTo ? [sendTo, ...hosts] : hosts;
  }
  return sendTo;
}

async function buildWorkflowStepEmailContent(
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  targetAttendee: ReminderTargetAttendee,
  recipient: EmailRecipientContext
): Promise<{ emailContent: EmailContent; emailBodyEmpty: boolean }> {
  if (step.reminderBody) {
    return buildCustomEmailContent(step, booking, targetAttendee, recipient);
  }
  if (step.template === WorkflowTemplates.REMINDER) {
    return {
      emailContent: await buildReminderEmailContent(booking, step.action, recipient),
      emailBodyEmpty: false,
    };
  }
  if (step.template === WorkflowTemplates.RATING) {
    return { emailContent: await buildRatingEmailContent(step, booking, recipient), emailBodyEmpty: false };
  }
  return {
    emailContent: {
      emailSubject: step.emailSubject || "",
      emailBody: `<body style="white-space: pre-wrap;">${step.reminderBody || ""}</body>`,
    },
    emailBodyEmpty: false,
  };
}

function isBookingBrandingDisabled(booking: ReminderBooking) {
  return booking.eventType?.team ? !!booking.eventType?.team?.hideBranding : !!booking.user?.hideBranding;
}

async function buildCustomEmailContent(
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  targetAttendee: ReminderTargetAttendee,
  { timeZone, locale }: EmailRecipientContext
) {
  const { responses } = getCalEventResponses({
    bookingFields: booking.eventType?.bookingFields ?? null,
    booking,
  });

  const bookerUrl = await getReminderBookerUrl(booking);

  const recipientEmail = getWorkflowRecipientEmail({
    action: step.action || WorkflowActions.EMAIL_ADDRESS,
    attendeeEmail: targetAttendee?.email,
    organizerEmail: booking.user?.email,
    sendToEmail: step.sendTo,
  });

  const variables: VariablesType = {
    eventName: booking.eventType?.title || "",
    organizerName: booking.user?.name || "",
    attendeeName: targetAttendee?.name || "",
    attendeeEmail: targetAttendee?.email || "",
    eventDate: dayjs(booking.startTime).tz(timeZone),
    eventEndTime: dayjs(booking.endTime).tz(timeZone),
    timeZone: timeZone,
    location: booking.location || "",
    additionalNotes: booking.description,
    responses: responses,
    meetingUrl: bookingMetadataSchema.parse(booking.metadata || {})?.videoCallUrl,
    cancelLink: `${bookerUrl}/booking/${booking.uid}?cancel=true${
      recipientEmail ? `&cancelledBy=${encodeURIComponent(recipientEmail)}` : ""
    }`,
    rescheduleLink: `${bookerUrl}/reschedule/${booking.uid}${
      recipientEmail ? `?rescheduledBy=${encodeURIComponent(recipientEmail)}` : ""
    }`,
    ratingUrl: `${bookerUrl}/booking/${booking.uid}?rating`,
    noShowUrl: `${bookerUrl}/booking/${booking.uid}?noShow=true`,
    attendeeTimezone: targetAttendee?.timeZone,
    eventTimeInAttendeeTimezone: dayjs(booking.startTime).tz(targetAttendee?.timeZone),
    eventEndTimeInAttendeeTimezone: dayjs(booking.endTime).tz(targetAttendee?.timeZone),
  };
  const emailLocale = locale || "en";
  const brandingDisabled = isBookingBrandingDisabled(booking);
  const timeFormat = getTimeFormatStringFromUserTimeFormat(booking.user?.timeFormat);

  const emailContent: EmailContent = {
    emailSubject: customTemplate(
      step.emailSubject || "",
      variables,
      emailLocale,
      timeFormat,
      brandingDisabled
    ).text,
    emailBody: customTemplate(step.reminderBody || "", variables, emailLocale, timeFormat, brandingDisabled)
      .html,
  };

  const emailBodyEmpty =
    customTemplate(step.reminderBody || "", variables, emailLocale, timeFormat).text.length === 0;

  return { emailContent, emailBodyEmpty };
}

async function buildReminderEmailContent(
  booking: ReminderBooking,
  action: ReminderWorkflowStep["action"],
  { name, attendeeName, timeZone }: EmailRecipientContext
) {
  const brandingDisabled = isBookingBrandingDisabled(booking);
  return emailReminderTemplate({
    isEditingMode: false,
    locale: booking.user?.locale || "en",
    t: await getTranslation(booking.user?.locale ?? "en", "common"),
    action,
    timeFormat: getTimeFormatStringFromUserTimeFormat(booking.user?.timeFormat),
    startTime: booking.startTime.toISOString() || "",
    endTime: booking.endTime.toISOString() || "",
    eventName: booking.eventType?.title || "",
    timeZone: timeZone || "",
    location: booking.location || "",
    meetingUrl: bookingMetadataSchema.parse(booking.metadata || {})?.videoCallUrl || "",
    otherPerson: attendeeName || "",
    name: name || "",
    isBrandingDisabled: brandingDisabled,
  });
}

async function buildRatingEmailContent(
  step: ReminderWorkflowStep,
  booking: ReminderBooking,
  { name, timeZone }: EmailRecipientContext
) {
  const bookerUrl = await getReminderBookerUrl(booking);
  return emailRatingTemplate({
    isEditingMode: true,
    locale: booking.user?.locale || "en",
    action: step.action || WorkflowActions.EMAIL_ADDRESS,
    t: await getTranslation(booking.user?.locale ?? "en", "common"),
    timeFormat: getTimeFormatStringFromUserTimeFormat(booking.user?.timeFormat),
    startTime: booking.startTime.toISOString() || "",
    endTime: booking.endTime.toISOString() || "",
    eventName: booking.eventType?.title || "",
    timeZone: timeZone || "",
    organizer: booking.user?.name || "",
    name: name || "",
    ratingUrl: `${bookerUrl}/booking/${booking.uid}?rating`,
    noShowUrl: `${bookerUrl}/booking/${booking.uid}?noShow=true`,
  });
}

async function buildCalendarEvent(booking: ReminderBooking) {
  const t = await getTranslation(booking.user?.locale ?? "en", "common");

  const attendeePromises = [];

  for (const attendee of booking.attendees) {
    attendeePromises.push(
      getTranslation(attendee.locale ?? "en", "common").then((tAttendee) => ({
        ...attendee,
        language: { locale: attendee.locale ?? "en", translate: tAttendee },
      }))
    );
  }

  const attendees = await Promise.all(attendeePromises);

  return {
    ...booking,
    startTime: dayjs(booking.startTime).utc().format(),
    endTime: dayjs(booking.endTime).utc().format(),
    type: booking.eventType?.slug ?? "",
    organizer: {
      name: booking.user?.name ?? "",
      email: booking.user?.email ?? "",
      timeZone: booking.user?.timeZone ?? "",
      language: { translate: t, locale: booking.user?.locale ?? "en" },
    },
    attendees,
    location: bookingMetadataSchema.parse(booking.metadata || {})?.videoCallUrl || booking.location,
    title: booking.title || booking.eventType?.title || "",
  };
}

async function scheduleMandatoryReminderEmail(args: EmailReminderArgs, context: EmailCronContext) {
  const { reminder, booking, targetAttendee } = args;
  const sendTo = targetAttendee?.email;

  const emailContent = await buildReminderEmailContent(booking, WorkflowActions.EMAIL_ATTENDEE, {
    name: targetAttendee?.name,
    attendeeName: booking.user?.name,
    timeZone: targetAttendee?.timeZone,
  });

  if (emailContent.emailSubject.length === 0 || !sendTo) {
    return;
  }

  const batchId = context.isSendgridEnabled ? await getBatchId() : undefined;

  const mailData = {
    subject: emailContent.emailSubject,
    to: [sendTo],
    html: replaceCloakedLinksInHtml(emailContent.emailBody),
    sender: reminder.workflowStep?.sender,
    ...(!booking.eventType?.hideOrganizerEmail && {
      replyTo: booking.eventType?.customReplyToEmail || booking.userPrimaryEmail || booking.user?.email,
    }),
  };

  await dispatchReminderEmail(args, mailData, batchId, context);
}

async function dispatchReminderEmail(
  { reminder, referenceUid }: EmailReminderArgs,
  mailData: ReminderMailData,
  batchId: string | undefined,
  context: EmailCronContext
) {
  if (context.isSendgridEnabled) {
    context.sendEmailPromises.push(
      sendSendgridMail({
        ...mailData,
        batchId,
        sendAt: Math.floor(new Date(reminder.scheduledDate).getTime() / 1000),
      })
    );
  } else {
    context.sendEmailPromises.push(
      sendOrScheduleWorkflowEmails({
        ...mailData,
        referenceUid,
        sendAt: reminder.scheduledDate,
      })
    );
  }

  await prisma.workflowReminder.update({
    where: {
      id: reminder.id,
    },
    data: {
      scheduled: true,
      referenceId: batchId,
      uuid: referenceUid,
    },
  });
}
