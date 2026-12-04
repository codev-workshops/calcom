import type dayjs from "@calcom/dayjs";
import { CalendarEventBuilder } from "@calcom/features/CalendarEventBuilder";
import AssignmentReasonRecorder from "@calcom/features/ee/round-robin/assignmentReason/AssignmentReasonRecorder";
import { UsersRepository } from "@calcom/features/users/users.repository";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { HttpError } from "@calcom/lib/http-error";
import { criticalLogger } from "@calcom/lib/logger.server";
import { getServerErrorFromUnknown } from "@calcom/lib/server/getServerErrorFromUnknown";
import type { PrismaClient } from "@calcom/prisma";
import type { AssignmentReasonEnum } from "@calcom/prisma/client";
import { SchedulingType } from "@calcom/prisma/enums";
import type { AppsStatus, CalendarEvent } from "@calcom/types/Calendar";
import { uuid } from "short-uuid";
import type { Logger } from "tslog";
import type { Booking } from "../../handleNewBooking/createBooking";
import { createBooking } from "../../handleNewBooking/createBooking";

export type CreatedBooking = Booking & {
  isShortCircuitedBooking?: boolean;
} & { appsStatus?: AppsStatus[]; paymentUid?: string; paymentId?: number };

export type AssignmentReason = { reasonEnum: AssignmentReasonEnum; reasonString: string };

type CreateBookingParams = Parameters<typeof createBooking>[0];

type AvailabilityData = {
  dateRanges: { start: dayjs.Dayjs; end: dayjs.Dayjs }[];
  oooExcludedDateRanges: { start: dayjs.Dayjs; end: dayjs.Dayjs }[];
};

export function formatAvailabilitySnapshot(data: AvailabilityData) {
  return {
    ...data,
    dateRanges: data.dateRanges.map(({ start, end }) => ({
      start: start.toISOString(),
      end: end.toISOString(),
    })),
    oooExcludedDateRanges: data.oooExcludedDateRanges.map(({ start, end }) => ({
      start: start.toISOString(),
      end: end.toISOString(),
    })),
  };
}

export type AssignmentReasonParams = {
  schedulingType: SchedulingType | null;
  bookingId: number;
  crmOwnerRecordType?: string | null;
  crmAppSlug?: string | null;
  contactOwnerEmail: string | null;
  routingFormResponseId?: number;
  crmRecordId?: string;
  teamId: number | null | undefined;
  organizerUserId: number;
  isRerouting: boolean;
  rescheduledBy?: string;
};

export async function recordRoundRobinAssignmentReason(
  params: AssignmentReasonParams
): Promise<AssignmentReason | undefined> {
  if (params.schedulingType !== SchedulingType.ROUND_ROBIN) return undefined;
  const { crmOwnerRecordType, crmAppSlug, contactOwnerEmail, routingFormResponseId, teamId } = params;
  if (crmOwnerRecordType && crmAppSlug && contactOwnerEmail && routingFormResponseId) {
    return AssignmentReasonRecorder.CRMOwnership({
      bookingId: params.bookingId,
      crmAppSlug,
      teamMemberEmail: contactOwnerEmail,
      recordType: crmOwnerRecordType,
      routingFormResponseId,
      recordId: params.crmRecordId,
    });
  }
  if (routingFormResponseId && teamId) {
    return AssignmentReasonRecorder.routingFormRoute({
      bookingId: params.bookingId,
      routingFormResponseId,
      organizerId: params.organizerUserId,
      teamId,
      isRerouting: params.isRerouting,
      reroutedByEmail: params.rescheduledBy,
    });
  }
  return undefined;
}

export function withBookingIdentifiers(
  evt: CalendarEvent,
  booking: { uid: string | null; oneTimePassword: string | null }
): CalendarEvent {
  const updatedEvtWithUid = CalendarEventBuilder.fromEvent(evt)
    ?.withUid(booking.uid ?? null)
    .build();

  if (!updatedEvtWithUid) {
    throw new HttpError({
      statusCode: 400,
      message: "Failed to build event with UID due to missing required fields",
    });
  }

  const updatedEvtWithPassword = CalendarEventBuilder.fromEvent(updatedEvtWithUid)
    ?.withOneTimePassword(booking.oneTimePassword ?? null)
    .build();

  if (!updatedEvtWithPassword) {
    throw new HttpError({
      statusCode: 400,
      message: "Failed to build event with one-time password due to missing required fields",
    });
  }

  return updatedEvtWithPassword;
}

export type BookingSeatParams = {
  prismaClient: PrismaClient;
  booking: Pick<CreatedBooking, "id" | "attendees">;
  bookerResponses: { email: string; attendeePhoneNumber?: string | null };
  additionalNotes: string | null | undefined;
  responses: CreateBookingParams["input"]["responses"];
  metadata: CreateBookingParams["reqBody"]["metadata"];
};

export async function createBookingSeatForBooker({
  prismaClient,
  booking,
  bookerResponses,
  additionalNotes,
  responses,
  metadata,
}: BookingSeatParams): Promise<string> {
  const currentAttendee = booking.attendees.find(
    (attendee) =>
      attendee.email === bookerResponses.email ||
      (bookerResponses.attendeePhoneNumber && attendee.phoneNumber === bookerResponses.attendeePhoneNumber)
  );

  // Save description to bookingSeat
  const uniqueAttendeeId = uuid();
  await prismaClient.bookingSeat.create({
    data: {
      referenceUid: uniqueAttendeeId,
      data: {
        description: additionalNotes,
        responses,
      },
      metadata,
      booking: {
        connect: {
          id: booking.id,
        },
      },
      attendee: {
        connect: {
          id: currentAttendee?.id,
        },
      },
    },
  });
  return uniqueAttendeeId;
}

export type PersistBookingParams = {
  createBookingParams: CreateBookingParams;
  prismaClient: PrismaClient;
  availableUsers: { id: number; availabilityData?: AvailabilityData }[];
  organizerSelectedCalendars: { id: string }[] | undefined;
  assignmentReason: Omit<AssignmentReasonParams, "bookingId">;
  seat: Omit<BookingSeatParams, "prismaClient" | "booking"> | null;
  eventTypeId: number;
  logger: Logger<unknown>;
};

async function createBookingWithSideData({
  createBookingParams,
  prismaClient,
  availableUsers,
  organizerSelectedCalendars,
  assignmentReason: assignmentReasonParams,
  seat,
}: PersistBookingParams) {
  const booking: CreatedBooking = await createBooking(createBookingParams);

  if (booking?.userId) {
    const usersRepository = new UsersRepository();
    await usersRepository.updateLastActiveAt(booking.userId);
    const organizerUserAvailability = availableUsers.find((user) => user.id === booking?.userId);

    criticalLogger.info(`Booking created`, {
      bookingUid: booking.uid,
      selectedCalendarIds: organizerSelectedCalendars?.map((c) => c.id) ?? [],
      availabilitySnapshot: organizerUserAvailability?.availabilityData
        ? formatAvailabilitySnapshot(organizerUserAvailability.availabilityData)
        : null,
    });
  }

  // If it's a round robin event, record the reason for the host assignment
  const assignmentReason = await recordRoundRobinAssignmentReason({
    ...assignmentReasonParams,
    bookingId: booking.id,
  });

  const evt = withBookingIdentifiers(createBookingParams.evt, booking);

  if (booking && booking.id && seat) {
    evt.attendeeSeatId = await createBookingSeatForBooker({ ...seat, prismaClient, booking });
  }

  return { booking, evt, assignmentReason };
}

/**
 * Logs a failure to save a booking and rethrows it; unique-constraint violations become a 409 BookingConflict.
 */
export function rethrowBookingSaveError(_err: unknown, eventTypeId: number, logger: Logger<unknown>): never {
  const err = getServerErrorFromUnknown(_err);
  logger.error(`Booking ${eventTypeId} failed`, "Error when saving booking to db", err.message);
  if (err.cause && typeof err.cause === "object" && "code" in err.cause && err.cause.code === "P2002") {
    throw new HttpError({
      statusCode: 409,
      message: ErrorCode.BookingConflict,
    });
  }
  throw err;
}

/**
 * Saves a non-dry-run booking and everything that is written together with it (last-active timestamp,
 * round robin assignment reason, booking seat). Save errors are handled by rethrowBookingSaveError.
 */
export async function persistBooking(params: PersistBookingParams) {
  try {
    return await createBookingWithSideData(params);
  } catch (_err) {
    rethrowBookingSaveError(_err, params.eventTypeId, params.logger);
  }
}
