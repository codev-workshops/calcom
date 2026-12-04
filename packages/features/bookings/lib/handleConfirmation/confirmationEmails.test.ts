import type { Workflow } from "@calcom/features/ee/workflows/lib/types";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDisabledConfirmationEmails, sendConfirmationEmails } from "./confirmationEmails";
import type { TracingLogger } from "./types";

const { sendScheduledEmailsAndSMSMock, allowHostMock, allowAttendeeMock } = vi.hoisted(() => ({
  sendScheduledEmailsAndSMSMock: vi.fn(),
  allowHostMock: vi.fn(),
  allowAttendeeMock: vi.fn(),
}));

vi.mock("@calcom/emails/email-manager", () => ({
  sendScheduledEmailsAndSMS: sendScheduledEmailsAndSMSMock,
}));

vi.mock("@calcom/features/ee/workflows/lib/allowDisablingStandardEmails", () => ({
  allowDisablingHostConfirmationEmails: allowHostMock,
  allowDisablingAttendeeConfirmationEmails: allowAttendeeMock,
}));

const workflows: Workflow[] = [];
const disabledMetadata = { disableStandardEmails: { confirmation: { host: true, attendee: true } } };
const evt = { title: "Meeting" } as CalendarEvent;

describe("getDisabledConfirmationEmails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps emails enabled when there are no workflows", () => {
    expect(getDisabledConfirmationEmails(undefined, disabledMetadata)).toEqual({
      isHostConfirmationEmailsDisabled: false,
      isAttendeeConfirmationEmailDisabled: false,
    });
    expect(allowHostMock).not.toHaveBeenCalled();
  });

  it("keeps emails enabled when metadata does not disable them", () => {
    expect(getDisabledConfirmationEmails(workflows, {})).toEqual({
      isHostConfirmationEmailsDisabled: false,
      isAttendeeConfirmationEmailDisabled: false,
    });
    expect(allowHostMock).not.toHaveBeenCalled();
    expect(allowAttendeeMock).not.toHaveBeenCalled();
  });

  it("disables emails only when the workflows allow it", () => {
    allowHostMock.mockReturnValue(true);
    allowAttendeeMock.mockReturnValue(false);

    expect(getDisabledConfirmationEmails(workflows, disabledMetadata)).toEqual({
      isHostConfirmationEmailsDisabled: true,
      isAttendeeConfirmationEmailDisabled: false,
    });
    expect(allowHostMock).toHaveBeenCalledWith(workflows);
    expect(allowAttendeeMock).toHaveBeenCalledWith(workflows);
  });
});

describe("sendConfirmationEmails", () => {
  const tracingLogger = { error: vi.fn() } as unknown as TracingLogger;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends emails with the created event metadata", async () => {
    allowHostMock.mockReturnValue(true);
    allowAttendeeMock.mockReturnValue(true);
    const metadata = { hangoutLink: "https://meet" };

    await sendConfirmationEmails({
      evt,
      metadata,
      workflows,
      eventTypeMetadata: disabledMetadata,
      emailsEnabled: true,
      tracingLogger,
    });

    expect(sendScheduledEmailsAndSMSMock).toHaveBeenCalledWith(
      { ...evt, additionalInformation: metadata },
      undefined,
      true,
      true,
      disabledMetadata
    );
  });

  it("does not send emails when disabled", async () => {
    await sendConfirmationEmails({
      evt,
      metadata: {},
      workflows,
      eventTypeMetadata: {},
      emailsEnabled: false,
      tracingLogger,
    });

    expect(sendScheduledEmailsAndSMSMock).not.toHaveBeenCalled();
  });

  it("logs and swallows email errors", async () => {
    const error = new Error("smtp down");
    sendScheduledEmailsAndSMSMock.mockRejectedValue(error);

    await expect(
      sendConfirmationEmails({
        evt,
        metadata: {},
        workflows,
        eventTypeMetadata: {},
        emailsEnabled: true,
        tracingLogger,
      })
    ).resolves.toBeUndefined();
    expect(tracingLogger.error).toHaveBeenCalledWith(error);
  });
});
