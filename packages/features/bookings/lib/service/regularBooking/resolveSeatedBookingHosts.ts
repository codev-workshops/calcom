import dayjs from "@calcom/dayjs";
import type { PrismaClient } from "@calcom/prisma";
import { BookingStatus, SchedulingType } from "@calcom/prisma/enums";

export function narrowRoundRobinUsersForExistingSeat<
  TUser extends { id: number; email: string; isFixed?: boolean },
>(
  users: TUser[],
  existingBooking: {
    userId: number | null;
    attendees: Array<{ email: string }>;
  }
): TUser[] {
  const fixedHosts = users.filter((user) => user.isFixed);
  const originalNonFixedHost = users.find((user) => !user.isFixed && user.id === existingBooking.userId);

  if (originalNonFixedHost) {
    return [...fixedHosts, originalNonFixedHost];
  }

  const attendeeEmailSet = new Set(existingBooking.attendees.map((attendee) => attendee.email));

  // In this case, the first booking user is a fixed host, so the chosen non-fixed host is added as an attendee of the booking
  const nonFixedAttendeeHost = users.find((user) => !user.isFixed && attendeeEmailSet.has(user.email));
  return [...fixedHosts, ...(nonFixedAttendeeHost ? [nonFixedAttendeeHost] : [])];
}

export async function resolveSeatedBookingState<
  TUser extends { id: number; email: string; isFixed?: boolean },
>({
  seatsPerTimeSlot,
  eventTypeId,
  schedulingType,
  bookingStart,
  users,
  prismaClient,
}: {
  seatsPerTimeSlot: number | null;
  eventTypeId: number;
  schedulingType: SchedulingType | null;
  bookingStart: string;
  users: TUser[];
  prismaClient: Pick<PrismaClient, "booking">;
}): Promise<{
  isFirstSeat: boolean;
  users: TUser[];
}> {
  if (!seatsPerTimeSlot) {
    return { isFirstSeat: true, users };
  }

  const booking = await prismaClient.booking.findFirst({
    where: {
      eventTypeId,
      startTime: new Date(dayjs(bookingStart).utc().format()),
      status: BookingStatus.ACCEPTED,
    },
    select: {
      userId: true,
      attendees: { select: { email: true } },
    },
  });

  if (!booking) {
    return { isFirstSeat: true, users };
  }

  const narrowedUsers =
    schedulingType === SchedulingType.ROUND_ROBIN
      ? narrowRoundRobinUsersForExistingSeat(users, booking)
      : users;

  return {
    isFirstSeat: false,
    users: narrowedUsers,
  };
}
