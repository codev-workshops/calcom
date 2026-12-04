import { WorkflowRepository } from "@calcom/features/ee/workflows/repositories/WorkflowRepository";
import {
  cancelNoShowTasksForBooking,
  deleteWebhookScheduledTriggers,
} from "@calcom/features/webhooks/lib/scheduleTrigger";
import logger from "@calcom/lib/logger";
import { safeStringify } from "@calcom/lib/safeStringify";

import { handleInternalNote } from "../handleInternalNote";
import type { CancelledBooking } from "./cancelBookingRecords";
import type { BookingToCancel } from "./validateCancellation";

const log = logger.getSubLogger({ prefix: ["handleCancelBooking"] });

export function getRejectedReasons(results: PromiseSettledResult<unknown>[]) {
  return results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => result.reason);
}

export async function cleanupScheduledTasksForBookings(updatedBookings: CancelledBooking[]) {
  try {
    const webhookTriggerPromises = [];
    const workflowReminderPromises = [];

    for (const booking of updatedBookings) {
      // delete scheduled webhook triggers of cancelled bookings
      webhookTriggerPromises.push(deleteWebhookScheduledTriggers({ booking }));
      webhookTriggerPromises.push(cancelNoShowTasksForBooking({ bookingUid: booking.uid }));

      //Workflows - cancel all reminders for cancelled bookings
      workflowReminderPromises.push(WorkflowRepository.deleteAllWorkflowReminders(booking.workflowReminders));
    }

    await Promise.allSettled([...webhookTriggerPromises, ...workflowReminderPromises]).then((results) => {
      const rejectedReasons = getRejectedReasons(results);

      if (rejectedReasons.length > 0) {
        log.error("An error occurred when deleting workflow reminders and webhook triggers", rejectedReasons);
      }
    });
  } catch (error) {
    log.error("Error deleting scheduled webhooks and workflows", safeStringify({ error }));
  }
}

export async function addCancellationInternalNote({
  booking,
  internalNote,
  userId,
  teamId,
}: {
  booking: BookingToCancel;
  internalNote?: Parameters<typeof handleInternalNote>[0]["internalNote"] | null;
  userId?: number;
  teamId?: number | null;
}) {
  try {
    if (internalNote && teamId) {
      await handleInternalNote({
        internalNote,
        booking,
        userId: userId || -1,
        teamId: teamId,
      });
    }
  } catch (error) {
    log.error("Error handlingInternalNote", safeStringify({ error }));
  }
}
