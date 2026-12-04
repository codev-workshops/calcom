import { BookingStatus, WebhookTriggerEvents } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  type BookingWebhooksParams,
  buildBookingWebhookData,
  triggerBookingWebhooks,
} from "./triggerBookingWebhooks";

const {
  mockHandleWebhookTrigger,
  mockGetWebhooks,
  mockScheduleTrigger,
  mockDeleteTriggers,
  mockCancelNoShow,
} = vi.hoisted(() => ({
  mockHandleWebhookTrigger: vi.fn(),
  mockGetWebhooks: vi.fn(),
  mockScheduleTrigger: vi.fn(),
  mockDeleteTriggers: vi.fn(),
  mockCancelNoShow: vi.fn(),
}));

vi.mock("@calcom/features/bookings/lib/handleWebhookTrigger", () => ({
  handleWebhookTrigger: mockHandleWebhookTrigger,
}));
vi.mock("@calcom/features/webhooks/lib/getWebhooks", () => ({ default: mockGetWebhooks }));
vi.mock("@calcom/features/webhooks/lib/scheduleTrigger", () => ({
  scheduleTrigger: mockScheduleTrigger,
  deleteWebhookScheduledTriggers: mockDeleteTriggers,
  cancelNoShowTasksForBooking: mockCancelNoShow,
}));

const evt = { title: "Meeting" } as unknown as CalendarEvent;

describe("buildBookingWebhookData", () => {
  it("builds the accepted webhook payload", () => {
    const data = buildBookingWebhookData({
      evt,
      eventTypeInfo: { eventTitle: "Event" },
      booking: { id: 1, smsReminderNumber: null },
      originalRescheduledBooking: {
        id: 2,
        startTime: new Date("2026-04-01T10:00:00.000Z"),
        endTime: new Date("2026-04-01T10:30:00.000Z"),
      },
      rescheduleUid: "old-uid",
      metadata: { videoCallUrl: "https://meet.example.com" },
      reqBodyMetadata: { source: "test" },
      eventTypeId: 10,
      rescheduledBy: "booker@example.com",
      assignmentReason: { reasonEnum: "ROUTING_FORM_ROUTING", reasonString: "routed" },
    });
    expect(data).toMatchObject({
      title: "Meeting",
      eventTitle: "Event",
      bookingId: 1,
      rescheduleId: 2,
      rescheduleUid: "old-uid",
      rescheduleStartTime: "2026-04-01T10:00:00Z",
      rescheduleEndTime: "2026-04-01T10:30:00Z",
      metadata: { videoCallUrl: "https://meet.example.com", source: "test" },
      eventTypeId: 10,
      status: "ACCEPTED",
      smsReminderNumber: undefined,
      rescheduledBy: "booker@example.com",
      assignmentReason: [{ reasonEnum: "ROUTING_FORM_ROUTING", reasonString: "routed" }],
    });
  });

  it("omits reschedule and assignment data for new bookings", () => {
    const data = buildBookingWebhookData({
      evt,
      eventTypeInfo: {},
      booking: { id: 1, smsReminderNumber: "+100" },
      originalRescheduledBooking: null,
      rescheduleUid: undefined,
      metadata: undefined,
      reqBodyMetadata: undefined,
      eventTypeId: 10,
      rescheduledBy: undefined,
      assignmentReason: undefined,
    });
    expect(data.rescheduleId).toBeUndefined();
    expect(data.rescheduleStartTime).toBeUndefined();
    expect(data.smsReminderNumber).toBe("+100");
    expect(data).not.toHaveProperty("assignmentReason");
  });
});

function buildParams(overrides: Partial<BookingWebhooksParams> = {}) {
  return {
    booking: { id: 1, uid: "uid-1", status: BookingStatus.ACCEPTED },
    originalRescheduledBooking: null,
    rescheduleUid: undefined,
    isConfirmedByDefault: true,
    calEventResponses: { name: "Booker" },
    subscriberOptions: { triggerEvent: WebhookTriggerEvents.BOOKING_CREATED },
    subscriberOptionsMeetingEnded: { triggerEvent: WebhookTriggerEvents.MEETING_ENDED },
    subscriberOptionsMeetingStarted: { triggerEvent: WebhookTriggerEvents.MEETING_STARTED },
    eventTrigger: WebhookTriggerEvents.BOOKING_CREATED,
    webhookData: { status: "ACCEPTED" },
    isDryRun: false,
    traceContext: {},
    logger: { error: vi.fn() },
    ...overrides,
  } as unknown as BookingWebhooksParams;
}

describe("triggerBookingWebhooks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetWebhooks.mockResolvedValue([{ subscriberUrl: "https://hook.example.com" }]);
  });

  it("schedules meeting triggers and sends the booking webhook for confirmed bookings", async () => {
    const params = buildParams();
    await triggerBookingWebhooks(params);
    expect(mockGetWebhooks).toHaveBeenNthCalledWith(1, params.subscriberOptionsMeetingEnded);
    expect(mockGetWebhooks).toHaveBeenNthCalledWith(2, params.subscriberOptionsMeetingStarted);
    expect(mockScheduleTrigger.mock.calls.map(([arg]) => arg.triggerEvent)).toEqual([
      WebhookTriggerEvents.MEETING_ENDED,
      WebhookTriggerEvents.MEETING_STARTED,
    ]);
    expect(mockScheduleTrigger.mock.calls[0][0].booking.responses).toEqual({ name: "Booker" });
    expect(mockDeleteTriggers).not.toHaveBeenCalled();
    expect(mockHandleWebhookTrigger).toHaveBeenCalledWith({
      subscriberOptions: params.subscriberOptions,
      eventTrigger: WebhookTriggerEvents.BOOKING_CREATED,
      webhookData: params.webhookData,
      isDryRun: false,
      traceContext: {},
    });
  });

  it("deletes the original booking's triggers on reschedule and logs scheduling failures", async () => {
    mockDeleteTriggers.mockRejectedValue(new Error("delete failed"));
    const params = buildParams({
      rescheduleUid: "old-uid",
      originalRescheduledBooking: { uid: "old-uid" } as BookingWebhooksParams["originalRescheduledBooking"],
    });
    await triggerBookingWebhooks(params);
    expect(mockDeleteTriggers).toHaveBeenCalledWith({ booking: { uid: "old-uid" }, isDryRun: false });
    expect(mockCancelNoShow).toHaveBeenCalledWith({ bookingUid: "old-uid" });
    expect(params.logger.error).toHaveBeenCalledWith(
      "Error while scheduling or canceling webhook triggers",
      expect.any(String)
    );
    expect(mockHandleWebhookTrigger).toHaveBeenCalledTimes(1);
  });

  it("sends the BOOKING_REQUESTED webhook as pending for bookings that need confirmation", async () => {
    const params = buildParams({ isConfirmedByDefault: false });
    await triggerBookingWebhooks(params);
    expect(mockGetWebhooks).not.toHaveBeenCalled();
    expect(params.subscriberOptions.triggerEvent).toBe(WebhookTriggerEvents.BOOKING_REQUESTED);
    expect(params.webhookData.status).toBe("PENDING");
    expect(mockHandleWebhookTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ eventTrigger: WebhookTriggerEvents.BOOKING_REQUESTED })
    );
  });
});
