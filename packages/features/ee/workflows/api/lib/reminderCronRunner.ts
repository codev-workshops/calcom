import process from "node:process";
import { BookingSeatRepository } from "@calcom/features/bookings/repositories/BookingSeatRepository";
import { getBookerBaseUrl } from "@calcom/features/ee/organizations/lib/getBookerUrlServer";
import prisma from "@calcom/prisma";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { PartialWorkflowReminder } from "../../lib/getWorkflowReminders";

export type ReminderBooking = NonNullable<PartialWorkflowReminder["booking"]>;
export type ReminderWorkflowStep = NonNullable<PartialWorkflowReminder["workflowStep"]>;
export type ReminderTargetAttendee = Awaited<ReturnType<typeof getReminderTargetAttendee>>;

export type ReminderCronCallbacks<TReminder> = {
  beforeFetch?: () => Promise<void>;
  fetchReminders: () => Promise<TReminder[]>;
  emptyResponse: () => NextResponse;
  processReminder: (reminder: TReminder) => Promise<void>;
  afterProcessing?: () => Promise<void>;
  successResponse: (reminders: TReminder[]) => NextResponse;
};

export function isAuthorizedCronRequest(req: NextRequest): boolean {
  const apiKey = req.headers.get("authorization") || req.nextUrl.searchParams.get("apiKey");
  return process.env.CRON_API_KEY === apiKey;
}

export async function runReminderCron<TReminder>(
  req: NextRequest,
  callbacks: ReminderCronCallbacks<TReminder>
): Promise<NextResponse> {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ message: "Not authenticated" }, { status: 401 });
  }

  await callbacks.beforeFetch?.();

  const reminders = await callbacks.fetchReminders();

  if (!reminders.length) {
    return callbacks.emptyResponse();
  }

  for (const reminder of reminders) {
    await callbacks.processReminder(reminder);
  }

  await callbacks.afterProcessing?.();

  return callbacks.successResponse(reminders);
}

// For seated events, get the correct attendee based on seatReferenceId
export async function getReminderTargetAttendee(booking: ReminderBooking, seatReferenceId: string | null) {
  let targetAttendee = booking.attendees[0];
  if (seatReferenceId) {
    const bookingSeatRepository = new BookingSeatRepository(prisma);
    const seatAttendeeData =
      await bookingSeatRepository.getByReferenceUidWithAttendeeDetails(seatReferenceId);
    if (seatAttendeeData?.attendee) {
      targetAttendee = seatAttendeeData.attendee;
    }
  }
  return targetAttendee;
}

export async function getReminderBookerUrl(booking: ReminderBooking) {
  const organizerOrganizationProfile = await prisma.profile.findFirst({
    where: {
      userId: booking.user?.id,
    },
  });

  const organizerOrganizationId = organizerOrganizationProfile?.organizationId;

  return getBookerBaseUrl(booking.eventType?.team?.parentId ?? organizerOrganizationId ?? null);
}
