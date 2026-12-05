import { HttpError } from "@calcom/lib/http-error";
import { WebhookTriggerEvents, WorkflowTriggerEvents } from "@calcom/prisma/enums";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  type BookingPaymentParams,
  findEventTypePaymentAppCredential,
  handleBookingPayment,
} from "./handleBookingPayment";

const { mockHandlePayment, mockHandleWebhookTrigger, mockScheduleWorkflows } = vi.hoisted(() => ({
  mockHandlePayment: vi.fn(),
  mockHandleWebhookTrigger: vi.fn(),
  mockScheduleWorkflows: vi.fn(),
}));

vi.mock("@calcom/features/bookings/lib/handlePayment", () => ({ handlePayment: mockHandlePayment }));
vi.mock("@calcom/features/bookings/lib/handleWebhookTrigger", () => ({
  handleWebhookTrigger: mockHandleWebhookTrigger,
}));
vi.mock("@calcom/features/ee/billing/credit-service", () => ({
  CreditService: class {
    hasAvailableCredits = vi.fn();
  },
}));
vi.mock("@calcom/features/ee/workflows/lib/service/WorkflowService", () => ({
  WorkflowService: { scheduleWorkflowsFilteredByTriggerEvent: mockScheduleWorkflows },
}));

const stripeCredential = {
  key: {},
  appId: "stripe",
  app: { categories: ["payment"], dirName: "stripepayment" },
};

function buildPrisma(credentials: unknown[]) {
  return { credential: { findMany: vi.fn().mockResolvedValue(credentials) } };
}

function buildParams(overrides: Partial<BookingPaymentParams> = {}) {
  return {
    booking: { id: 1, uid: "uid-1", user: null },
    evt: { title: "Meeting", attendeeSeatId: undefined },
    eventType: {
      slug: "paid",
      schedulingType: null,
      hosts: [],
      metadata: null,
      bookingFields: [],
      owner: null,
    },
    organizerUser: { id: 2, username: "organizer" },
    paymentAppData: { credentialId: undefined, appId: "stripe", price: 100 },
    prismaClient: buildPrisma([stripeCredential]),
    bookerName: "Booker",
    bookerEmail: "booker@example.com",
    bookerPhoneNumber: null,
    language: "en",
    isDryRun: false,
    webhook: {
      triggerForUser: true,
      eventTypeId: 10,
      teamId: null,
      orgId: null,
      platformClientId: undefined,
      webhookData: { bookingId: 1 },
      traceContext: {},
    },
    workflow: {
      workflows: [],
      smsReminderNumber: undefined,
      rescheduleReason: undefined,
      metadata: undefined,
      bookerUrl: "https://cal.example.com",
      isNormalBookingOrFirstRecurringSlot: true,
    },
    logger: { debug: vi.fn(), error: vi.fn() },
    ...overrides,
  } as unknown as BookingPaymentParams;
}

describe("findEventTypePaymentAppCredential", () => {
  it("looks up the organizer's payment credentials and returns the event type's app", async () => {
    const prismaClient = buildPrisma([{ ...stripeCredential, appId: "paypal" }, stripeCredential]);
    const credential = await findEventTypePaymentAppCredential({
      prismaClient: prismaClient as unknown as BookingPaymentParams["prismaClient"],
      paymentAppData: { credentialId: undefined, appId: "stripe" },
      organizerUserId: 2,
    });
    expect(credential).toBe(stripeCredential);
    expect(prismaClient.credential.findMany.mock.calls[0][0].where).toEqual({
      userId: 2,
      app: { categories: { hasSome: ["payment"] } },
    });
  });

  it("uses the configured credential id and fails when the app credential is missing", async () => {
    const prismaClient = buildPrisma([]);
    const error = await findEventTypePaymentAppCredential({
      prismaClient: prismaClient as unknown as BookingPaymentParams["prismaClient"],
      paymentAppData: { credentialId: 5, appId: "stripe" },
      organizerUserId: 2,
    }).catch((e) => e);
    expect(prismaClient.credential.findMany.mock.calls[0][0].where.id).toBe(5);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe("Missing payment credentials");
  });
});

describe("handleBookingPayment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHandlePayment.mockResolvedValue({ id: 99, uid: "payment-uid" });
  });

  it("creates the payment, then triggers the payment initiated webhook and workflows", async () => {
    const params = buildParams();
    const payment = await handleBookingPayment(params);
    expect(payment).toEqual({ id: 99, uid: "payment-uid" });
    expect(params.booking.user).toBe(params.organizerUser);
    expect(mockHandlePayment).toHaveBeenCalledWith(
      expect.objectContaining({ paymentAppCredentials: stripeCredential, bookerEmail: "booker@example.com" })
    );
    expect(mockHandleWebhookTrigger).toHaveBeenCalledWith({
      subscriberOptions: expect.objectContaining({
        userId: 2,
        triggerEvent: WebhookTriggerEvents.BOOKING_PAYMENT_INITIATED,
      }),
      eventTrigger: WebhookTriggerEvents.BOOKING_PAYMENT_INITIATED,
      webhookData: { bookingId: 1, paymentId: 99 },
      isDryRun: false,
      traceContext: {},
    });
    expect(mockScheduleWorkflows).toHaveBeenCalledWith(
      expect.objectContaining({ triggers: [WorkflowTriggerEvents.BOOKING_PAYMENT_INITIATED] })
    );
    expect(mockHandlePayment.mock.invocationCallOrder[0]).toBeLessThan(
      mockHandleWebhookTrigger.mock.invocationCallOrder[0]
    );
  });

  it("skips workflows for later recurring slots and logs workflow errors without failing", async () => {
    const params = buildParams();
    params.workflow.isNormalBookingOrFirstRecurringSlot = false;
    await handleBookingPayment(params);
    expect(mockScheduleWorkflows).not.toHaveBeenCalled();

    mockScheduleWorkflows.mockRejectedValue(new Error("workflow failed"));
    const failing = buildParams();
    await expect(handleBookingPayment(failing)).resolves.toEqual({ id: 99, uid: "payment-uid" });
    expect(failing.logger.error).toHaveBeenCalledWith(
      "Error while scheduling workflow reminders for booking payment initiated",
      expect.any(String)
    );
  });
});
