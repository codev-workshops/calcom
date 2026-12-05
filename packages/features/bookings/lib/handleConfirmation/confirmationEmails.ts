import { sendScheduledEmailsAndSMS } from "@calcom/emails/email-manager";
import {
  allowDisablingAttendeeConfirmationEmails,
  allowDisablingHostConfirmationEmails,
} from "@calcom/features/ee/workflows/lib/allowDisablingStandardEmails";
import type { Workflow } from "@calcom/features/ee/workflows/lib/types";
import type { EventTypeMetadata } from "@calcom/prisma/zod-utils";
import type { AdditionalInformation, CalendarEvent } from "@calcom/types/Calendar";

import type { TracingLogger } from "./types";

export function getDisabledConfirmationEmails(
  workflows: Workflow[] | undefined,
  eventTypeMetadata: EventTypeMetadata
): { isHostConfirmationEmailsDisabled: boolean; isAttendeeConfirmationEmailDisabled: boolean } {
  let isHostConfirmationEmailsDisabled = false;
  let isAttendeeConfirmationEmailDisabled = false;

  if (workflows) {
    isHostConfirmationEmailsDisabled = eventTypeMetadata?.disableStandardEmails?.confirmation?.host || false;
    isAttendeeConfirmationEmailDisabled =
      eventTypeMetadata?.disableStandardEmails?.confirmation?.attendee || false;

    if (isHostConfirmationEmailsDisabled) {
      isHostConfirmationEmailsDisabled = allowDisablingHostConfirmationEmails(workflows);
    }

    if (isAttendeeConfirmationEmailDisabled) {
      isAttendeeConfirmationEmailDisabled = allowDisablingAttendeeConfirmationEmails(workflows);
    }
  }

  return { isHostConfirmationEmailsDisabled, isAttendeeConfirmationEmailDisabled };
}

export async function sendConfirmationEmails({
  evt,
  metadata,
  workflows,
  eventTypeMetadata,
  emailsEnabled,
  tracingLogger,
}: {
  evt: CalendarEvent;
  metadata: AdditionalInformation;
  workflows: Workflow[] | undefined;
  eventTypeMetadata: EventTypeMetadata;
  emailsEnabled: boolean;
  tracingLogger: TracingLogger;
}): Promise<void> {
  try {
    const { isHostConfirmationEmailsDisabled, isAttendeeConfirmationEmailDisabled } =
      getDisabledConfirmationEmails(workflows, eventTypeMetadata);

    if (emailsEnabled) {
      await sendScheduledEmailsAndSMS(
        { ...evt, additionalInformation: metadata },
        undefined,
        isHostConfirmationEmailsDisabled,
        isAttendeeConfirmationEmailDisabled,
        eventTypeMetadata
      );
    }
  } catch (error) {
    tracingLogger.error(error);
  }
}
