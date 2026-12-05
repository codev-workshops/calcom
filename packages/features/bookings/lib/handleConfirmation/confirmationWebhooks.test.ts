import { WebhookTriggerEvents } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildConfirmationPayload, sendConfirmationWebhooks } from "./confirmationWebhooks";
import type { ConfirmedBooking, HandleConfirmationBooking, TracingLogger } from "./types";

const { getWebhooksMock, scheduleTriggerMock, sendPayloadMock, scheduleNoShowTriggersMock } = vi.hoisted(
  () => ({
    getWebhooksMock: vi.fn(),
    scheduleTriggerMock: vi.fn(),
    sendPayloadMock: vi.fn(),
    scheduleNoShowTriggersMock: vi.fn(),
  })
);

vi.mock("@calcom/features/webhooks/lib/getWebhooks", () => ({ default: getWebhooksMock }));
vi.mock("@calcom/features/webhooks/lib/scheduleTrigger", () => ({ scheduleTrigger: scheduleTriggerMock }));
vi.mock("@calcom/features/webhooks/lib/sendOrSchedulePayload", () => ({ default: sendPayloadMock }));
vi.mock("../getCalEventResponses", () => ({
  getCalEventResponses: () => ({ responses: { name: "x" }, userFieldsResponses: {} }),
}));
vi.mock("../handleNewBooking/scheduleNoShowTriggers", () => ({
  scheduleNoShowTriggers: scheduleNoShowTriggersMock,
}));

const evt = { title: "Meeting", bookingId: 5, uid: "uid-5", attendees: [] } as unknown as CalendarEvent;

const eventType: NonNullable<HandleConfirmationBooking["eventType"]> = {
  currency: "usd",
  description: "desc",
  id: 9,
  length: 30,
  price: 100,
  requiresConfirmation: true,
  title: "Intro",
  teamId: 3,
};

const booking: HandleConfirmationBooking = {
  startTime: new Date("2050-01-01T00:00:00.000Z"),
  id: 5,
  uid: "uid-5",
  eventType,
  eventTypeId: 9,
  smsReminderNumber: "+100",
  userId: 11,
  location: "integrations:daily",
};

const updatedBookings = [{ id: 5 }, { id: 6 }] as ConfirmedBooking[];

describe("buildConfirmationPayload", () => {
  it("builds the ACCEPTED payload with event type info", () => {
    expect(
      buildConfirmationPayload({
        evt,
        eventType,
        bookingId: 5,
        smsReminderNumber: null,
        meetingUrl: "https://meet",
        platformClientParams: { platformClientId: "client" },
      })
    ).toEqual({
      ...evt,
      eventTitle: "Intro",
      eventDescription: "desc",
      requiresConfirmation: true,
      price: 100,
      currency: "usd",
      length: 30,
      bookingId: 5,
      eventTypeId: 9,
      status: "ACCEPTED",
      smsReminderNumber: undefined,
      metadata: { videoCallUrl: "https://meet" },
      platformClientId: "client",
    });
  });

  it("omits metadata without a meeting url and handles a missing event type", () => {
    const payload = buildConfirmationPayload({
      evt,
      eventType: null,
      bookingId: 5,
      smsReminderNumber: "+1",
      meetingUrl: "",
    });

    expect(payload.metadata).toBeUndefined();
    expect(payload.requiresConfirmation).toBeNull();
    expect(payload.smsReminderNumber).toBe("+1");
  });
});

describe("sendConfirmationWebhooks", () => {
  const tracingLogger = { error: vi.fn() } as unknown as TracingLogger;
  const subscriber = (id: string) => ({ id, secret: `secret-${id}`, subscriberUrl: `https://${id}` });

  beforeEach(() => {
    vi.clearAllMocks();
    getWebhooksMock.mockImplementation(({ triggerEvent }: { triggerEvent: string }) => {
      if (triggerEvent === WebhookTriggerEvents.BOOKING_CREATED)
        return Promise.resolve([subscriber("created")]);
      if (triggerEvent === WebhookTriggerEvents.MEETING_STARTED)
        return Promise.resolve([subscriber("started")]);
      return Promise.resolve([subscriber("ended")]);
    });
    scheduleTriggerMock.mockResolvedValue(undefined);
    sendPayloadMock.mockResolvedValue(undefined);
  });

  const run = () =>
    sendConfirmationWebhooks({
      evt,
      booking,
      bookingId: 5,
      updatedBookings,
      ownership: { userId: 11, teamId: 4, orgId: 2 },
      triggerForUser: true,
      meetingUrl: "https://meet",
      platformClientParams: { platformClientId: "client" },
      tracingLogger,
    });

  it("looks up subscribers in order with the right team ids", async () => {
    await run();

    expect(getWebhooksMock.mock.calls.map(([args]) => [args.triggerEvent, args.teamId])).toEqual([
      [WebhookTriggerEvents.BOOKING_CREATED, 4],
      [WebhookTriggerEvents.MEETING_STARTED, 3],
      [WebhookTriggerEvents.MEETING_ENDED, 3],
    ]);
    expect(getWebhooksMock.mock.calls[0][0]).toMatchObject({
      userId: 11,
      eventTypeId: 9,
      orgId: 2,
      oAuthClientId: "client",
    });
  });

  it("schedules meeting triggers per subscriber and booking, then no-show triggers", async () => {
    await run();

    expect(scheduleTriggerMock.mock.calls.map(([args]) => [args.triggerEvent, args.booking.id])).toEqual([
      [WebhookTriggerEvents.MEETING_STARTED, 5],
      [WebhookTriggerEvents.MEETING_STARTED, 6],
      [WebhookTriggerEvents.MEETING_ENDED, 5],
      [WebhookTriggerEvents.MEETING_ENDED, 6],
    ]);
    expect(scheduleTriggerMock.mock.calls[0][0].booking.responses).toEqual({ name: "x" });
    expect(scheduleNoShowTriggersMock).toHaveBeenCalledWith({
      booking: { startTime: booking.startTime, id: 5, location: "integrations:daily", uid: "uid-5" },
      triggerForUser: true,
      organizerUser: { id: 11 },
      eventTypeId: 9,
      teamId: 4,
      orgId: 2,
      oAuthClientId: "client",
    });
  });

  it("sends BOOKING_CREATED and returns the payload", async () => {
    const payload = await run();

    expect(sendPayloadMock).toHaveBeenCalledWith(
      "secret-created",
      WebhookTriggerEvents.BOOKING_CREATED,
      expect.any(String),
      subscriber("created"),
      payload
    );
    expect(payload).toMatchObject({ bookingId: 5, status: "ACCEPTED", smsReminderNumber: "+100" });
  });

  it("logs failed BOOKING_CREATED deliveries without throwing", async () => {
    sendPayloadMock.mockRejectedValue(new Error("down"));

    await expect(run()).resolves.toBeDefined();
    expect(tracingLogger.error).toHaveBeenCalledWith(
      "Error executing webhook for event: BOOKING_CREATED, URL: https://created, bookingId: 5, bookingUid: uid-5, platformClientId: client",
      expect.any(String)
    );
  });
});
