import { DailyLocationType } from "@calcom/app-store/constants";
import { FAKE_DAILY_CREDENTIAL } from "@calcom/app-store/dailyvideo/lib/VideoApiAdapter";
import { eventTypeMetaDataSchemaWithTypedApps } from "@calcom/app-store/zod-utils";
import EventManager from "@calcom/features/bookings/lib/EventManager";
import logger from "@calcom/lib/logger";
import { safeStringify } from "@calcom/lib/safeStringify";
import prisma from "@calcom/prisma";
import type { CalendarEvent } from "@calcom/types/Calendar";

import { getAllCredentialsIncludeServiceAccountKey } from "../getAllCredentialsForUsersOnEvent/getAllCredentials";
import type { BookingToCancel } from "./validateCancellation";

const log = logger.getSubLogger({ prefix: ["handleCancelBooking"] });

export function isBookingInRecurringSeries(
  booking: Pick<BookingToCancel, "eventType" | "recurringEventId">,
  allRemainingBookings?: boolean
) {
  return !!(booking.eventType?.recurringEvent && booking.recurringEventId && allRemainingBookings);
}

function parseEventTypeMetadata(booking: BookingToCancel) {
  const parsed = eventTypeMetaDataSchemaWithTypedApps.safeParse(booking.eventType?.metadata || null);

  if (!parsed.success) {
    log.error(`Error parsing metadata`, safeStringify({ error: parsed?.error }));
    throw new Error("Error parsing metadata");
  }

  return parsed.data;
}

export async function deleteCancelledBookingIntegrations({
  booking,
  evt,
  allRemainingBookings,
}: {
  booking: BookingToCancel;
  evt: CalendarEvent;
  allRemainingBookings?: boolean;
}) {
  /** TODO: Remove this without breaking functionality */
  if (booking.location === DailyLocationType) {
    booking.user.credentials.push({
      ...FAKE_DAILY_CREDENTIAL,
      teamId: booking.eventType?.team?.id || null,
    });
  }

  const isRecurringSeries = isBookingInRecurringSeries(booking, allRemainingBookings);

  try {
    const eventTypeMetadata = parseEventTypeMetadata(booking);

    const credentials = await getAllCredentialsIncludeServiceAccountKey(booking.user, {
      ...booking.eventType,
      metadata: eventTypeMetadata,
    });

    const eventManager = new EventManager({ ...booking.user, credentials }, eventTypeMetadata?.apps);

    await eventManager.cancelEvent(evt, booking.references, isRecurringSeries);

    await prisma.bookingReference.updateMany({
      where: {
        bookingId: booking.id,
      },
      data: { deleted: true },
    });
  } catch (error) {
    log.error(`Error deleting integrations`, safeStringify({ error }));
  }
}
