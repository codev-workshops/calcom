import type { EventPayloadType } from "@calcom/features/webhooks/lib/sendPayload";
import type { PrismaClient } from "@calcom/prisma";
import { WebhookTriggerEvents } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSuccessfulPaymentExternalId, sendBookingPaidWebhooks } from "./confirmationPayment";
import type { HandleConfirmationBooking, TracingLogger } from "./types";

const { getWebhooksMock, sendPayloadMock } = vi.hoisted(() => ({
  getWebhooksMock: vi.fn(),
  sendPayloadMock: vi.fn(),
}));

vi.mock("@calcom/features/webhooks/lib/getWebhooks", () => ({ default: getWebhooksMock }));
vi.mock("@calcom/features/webhooks/lib/sendOrSchedulePayload", () => ({ default: sendPayloadMock }));

describe("getSuccessfulPaymentExternalId", () => {
  it("returns the external id of the first successful payment", () => {
    expect(
      getSuccessfulPaymentExternalId([
        { id: 1, success: false, externalId: "a" },
        { id: 2, success: true, externalId: "b" },
      ])
    ).toBe("b");
  });

  it("returns undefined without a successful payment", () => {
    expect(getSuccessfulPaymentExternalId([{ id: 1, success: false, externalId: "a" }])).toBeUndefined();
    expect(getSuccessfulPaymentExternalId(undefined)).toBeUndefined();
  });
});

describe("sendBookingPaidWebhooks", () => {
  const findUniqueMock = vi.fn();
  const prisma = { booking: { findUnique: findUniqueMock } } as unknown as PrismaClient;
  const tracingLogger = { error: vi.fn() } as unknown as TracingLogger;
  const evt = {
    bookingId: 5,
    uid: "uid-5",
    attendees: [{ email: "booker@example.com" }],
  } as unknown as CalendarEvent;
  const booking = {
    eventTypeId: 9,
    eventType: { id: 9, title: "Intro", teamId: 3 },
  } as HandleConfirmationBooking;
  const sub = { id: "paid", secret: "secret-paid", subscriberUrl: "https://paid" };

  beforeEach(() => {
    vi.clearAllMocks();
    getWebhooksMock.mockResolvedValue([sub]);
    findUniqueMock.mockResolvedValue({
      payment: [
        { id: 70, success: false, externalId: "ext-0" },
        { id: 71, success: true, externalId: "ext-1" },
      ],
    });
    sendPayloadMock.mockResolvedValue(undefined);
  });

  const run = (payload: EventPayloadType) =>
    sendBookingPaidWebhooks({
      prisma,
      evt,
      booking,
      bookingId: 5,
      ownership: { userId: 11, orgId: 2 },
      payload,
      platformClientParams: { platformClientId: "client" },
      tracingLogger,
    });

  it("adds payment details to the payload and sends BOOKING_PAID", async () => {
    const payload = { metadata: { videoCallUrl: "https://meet" } } as unknown as EventPayloadType;

    await run(payload);

    expect(getWebhooksMock).toHaveBeenCalledWith({
      userId: 11,
      eventTypeId: 9,
      triggerEvent: WebhookTriggerEvents.BOOKING_PAID,
      teamId: 3,
      orgId: 2,
      oAuthClientId: "client",
    });
    expect(findUniqueMock).toHaveBeenCalledWith({
      where: { id: 5 },
      select: { payment: { select: { id: true, success: true, externalId: true } } },
    });
    expect(payload.paymentId).toBe(70);
    expect(payload.metadata).toEqual({
      identifier: "cal.com",
      bookingId: 5,
      eventTypeId: 9,
      bookerEmail: "booker@example.com",
      eventTitle: "Intro",
      externalId: "ext-1",
    });
    expect(sendPayloadMock).toHaveBeenCalledWith(
      "secret-paid",
      WebhookTriggerEvents.BOOKING_PAID,
      expect.any(String),
      sub,
      payload
    );
  });

  it("logs failed deliveries without rejecting", async () => {
    sendPayloadMock.mockRejectedValue(new Error("down"));

    await expect(run({} as EventPayloadType)).resolves.toBeUndefined();
    await vi.waitFor(() =>
      expect(tracingLogger.error).toHaveBeenCalledWith(
        "Error executing webhook for event: BOOKING_PAID, URL: https://paid, bookingId: 5, bookingUid: uid-5",
        expect.any(String)
      )
    );
  });
});
