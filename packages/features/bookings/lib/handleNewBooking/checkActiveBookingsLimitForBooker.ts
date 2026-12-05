import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import logger from "@calcom/lib/logger";
import prisma from "@calcom/prisma";
import { BookingStatus } from "@calcom/prisma/enums";

const log: ReturnType<typeof logger.getSubLogger> = logger.getSubLogger({
  prefix: ["[checkActiveBookingsLimitForBooker]"],
});

// Prisma compiles case-insensitive `equals` to ILIKE on Postgres, so LIKE wildcards must be escaped.
const escapeLikePattern = (value: string): string => value.replace(/[\\%_]/g, "\\$&");

/** If we don't need the last record then we should just use COUNT */
const checkActiveBookingsLimit = async ({
  eventTypeId,
  maxActiveBookingsPerBooker,
  bookerEmail,
  bookingStartTime,
}: {
  eventTypeId: number;
  maxActiveBookingsPerBooker: number;
  bookerEmail: string;
  bookingStartTime: Date;
}): Promise<void> => {
  const bookingsCount = await prisma.booking.count({
    where: {
      eventTypeId,
      startTime: {
        gte: new Date(),
      },
      // A pending booking for the requested slot is a retry that handleNewBooking returns as-is,
      // but only when the attendee email matches exactly, as in getValidBookingFromEventTypeForAttendee.
      OR: [
        { status: BookingStatus.ACCEPTED },
        {
          status: BookingStatus.PENDING,
          NOT: { startTime: bookingStartTime, attendees: { some: { email: bookerEmail } } },
        },
      ],
      attendees: {
        some: {
          email: {
            equals: escapeLikePattern(bookerEmail),
            mode: "insensitive",
          },
        },
      },
    },
  });

  if (bookingsCount >= maxActiveBookingsPerBooker) {
    log.warn(`Maximum booking limit reached for ${bookerEmail} for event type ${eventTypeId}`);
    throw new ErrorWithCode(ErrorCode.BookerLimitExceeded, ErrorCode.BookerLimitExceeded, {
      count: maxActiveBookingsPerBooker,
    });
  }
};

const checkActiveBookingsLimitAndOfferReschedule = async ({
  eventTypeId,
  maxActiveBookingsPerBooker,
  bookerEmail,
  bookingStartTime,
}: {
  eventTypeId: number;
  maxActiveBookingsPerBooker: number;
  bookerEmail: string;
  bookingStartTime: Date;
}): Promise<void> => {
  const bookingsCount = await prisma.booking.findMany({
    where: {
      eventTypeId,
      startTime: {
        gte: new Date(),
      },
      // A pending booking for the requested slot is a retry that handleNewBooking returns as-is,
      // but only when the attendee email matches exactly, as in getValidBookingFromEventTypeForAttendee.
      OR: [
        { status: BookingStatus.ACCEPTED },
        {
          status: BookingStatus.PENDING,
          NOT: { startTime: bookingStartTime, attendees: { some: { email: bookerEmail } } },
        },
      ],
      attendees: {
        some: {
          email: {
            equals: escapeLikePattern(bookerEmail),
            mode: "insensitive",
          },
        },
      },
    },
    orderBy: {
      startTime: "desc",
    },
    take: maxActiveBookingsPerBooker,
    select: {
      uid: true,
      startTime: true,
      attendees: {
        select: {
          name: true,
          email: true,
        },
      },
    },
  });

  const lastBooking = bookingsCount[bookingsCount.length - 1];

  if (bookingsCount.length >= maxActiveBookingsPerBooker) {
    log.warn(`Maximum booking limit reached for ${bookerEmail} for event type ${eventTypeId}`);
    throw new ErrorWithCode(
      ErrorCode.BookerLimitExceededReschedule,
      ErrorCode.BookerLimitExceededReschedule,
      {
        rescheduleUid: lastBooking.uid,
        startTime: lastBooking.startTime,
        attendees: lastBooking.attendees,
      }
    );
  }
};

export const checkActiveBookingsLimitForBooker = async ({
  eventTypeId,
  maxActiveBookingsPerBooker,
  bookerEmail,
  bookingStartTime,
  offerToRescheduleLastBooking,
}: {
  eventTypeId: number;
  maxActiveBookingsPerBooker: number | null;
  bookerEmail: string;
  bookingStartTime: Date;
  offerToRescheduleLastBooking: boolean;
}): Promise<void> => {
  if (!maxActiveBookingsPerBooker) {
    return;
  }

  if (offerToRescheduleLastBooking) {
    await checkActiveBookingsLimitAndOfferReschedule({
      eventTypeId,
      maxActiveBookingsPerBooker,
      bookerEmail,
      bookingStartTime,
    });
  } else {
    await checkActiveBookingsLimit({
      eventTypeId,
      maxActiveBookingsPerBooker,
      bookerEmail,
      bookingStartTime,
    });
  }
};
