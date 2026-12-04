import type { PrismaClient } from "@calcom/prisma";
import type { Prisma } from "@calcom/prisma/client";
import { BookingStatus } from "@calcom/prisma/enums";
import type { CreateUpdateResult } from "@calcom/types/EventManager";

import type { ConfirmedBooking } from "./types";

type ConfirmBookingsArgs = {
  prisma: PrismaClient;
  recurringEventId?: string;
  bookingId: number;
  bookingMetadata?: Prisma.JsonValue;
  referencesToCreate: CreateUpdateResult["referencesToCreate"];
  paid?: boolean;
  meetingUrl: string;
};

function withVideoCallUrl(metadata: Prisma.JsonValue | undefined, meetingUrl: string) {
  return {
    ...(typeof metadata === "object" ? metadata : {}),
    videoCallUrl: meetingUrl,
  };
}

export const confirmedBookingSelect = {
  eventType: {
    select: {
      slug: true,
      bookingFields: true,
      schedulingType: true,
      hosts: {
        select: {
          user: {
            select: {
              email: true,
              destinationCalendar: {
                select: {
                  primaryEmail: true,
                },
              },
            },
          },
        },
      },
      owner: {
        select: {
          hideBranding: true,
        },
      },
    },
  },
  description: true,
  cancellationReason: true,
  attendees: true,
  responses: true,
  location: true,
  title: true,
  uid: true,
  startTime: true,
  metadata: true,
  endTime: true,
  smsReminderNumber: true,
  customInputs: true,
  id: true,
} satisfies Prisma.BookingSelect;

export async function confirmRecurringBookings({
  prisma,
  recurringEventId,
  referencesToCreate,
  paid,
  meetingUrl,
}: Omit<ConfirmBookingsArgs, "bookingId" | "bookingMetadata"> & {
  recurringEventId: string;
}): Promise<ConfirmedBooking[]> {
  // The booking to confirm is a recurring event and comes from /booking/recurring, proceeding to mark all related
  // bookings as confirmed. Prisma updateMany does not support relations, so doing this in two steps for now.
  const unconfirmedRecurringBookings = await prisma.booking.findMany({
    where: {
      recurringEventId,
      status: BookingStatus.PENDING,
    },
  });

  const updateBookingsPromise = unconfirmedRecurringBookings.map((recurringBooking) =>
    prisma.booking.update({
      where: {
        id: recurringBooking.id,
      },
      data: {
        status: BookingStatus.ACCEPTED,
        references: {
          create: referencesToCreate,
        },
        paid,
        metadata: withVideoCallUrl(recurringBooking.metadata, meetingUrl),
      },
      select: confirmedBookingSelect,
    })
  );

  return Promise.all(updateBookingsPromise);
}

export async function confirmSingleBooking({
  prisma,
  bookingId,
  bookingMetadata,
  referencesToCreate,
  meetingUrl,
}: Omit<ConfirmBookingsArgs, "recurringEventId" | "paid">): Promise<ConfirmedBooking> {
  // @NOTE: be careful with this as if any error occurs before this booking doesn't get confirmed
  // Should perform update on booking (confirm) -> then trigger the rest handlers
  return prisma.booking.update({
    where: {
      id: bookingId,
    },
    data: {
      status: BookingStatus.ACCEPTED,
      references: {
        create: referencesToCreate,
      },
      metadata: withVideoCallUrl(bookingMetadata, meetingUrl),
    },
    select: confirmedBookingSelect,
  });
}

export async function confirmBookings(args: ConfirmBookingsArgs): Promise<ConfirmedBooking[]> {
  const { recurringEventId } = args;
  if (recurringEventId) {
    return confirmRecurringBookings({ ...args, recurringEventId });
  }
  return [await confirmSingleBooking(args)];
}
