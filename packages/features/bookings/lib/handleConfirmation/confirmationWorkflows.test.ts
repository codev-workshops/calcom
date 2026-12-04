import type { Workflow } from "@calcom/features/ee/workflows/lib/types";
import type { TraceContext } from "@calcom/lib/tracing";
import { WorkflowTriggerEvents } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildCalendarEventForConfirmedBooking,
  buildCalendarEventForPaidWorkflow,
  scheduleBookingPaidWorkflows,
  scheduleWorkflowsForConfirmedBookings,
} from "./confirmationWorkflows";
import type { ConfirmedBooking, TracingLogger } from "./types";

const { scheduleMandatoryReminderMock, scheduleForNewBookingMock, scheduleFilteredMock } = vi.hoisted(() => ({
  scheduleMandatoryReminderMock: vi.fn(),
  scheduleForNewBookingMock: vi.fn(),
  scheduleFilteredMock: vi.fn(),
}));

vi.mock("@calcom/ee/workflows/lib/reminders/scheduleMandatoryReminder", () => ({
  scheduleMandatoryReminder: scheduleMandatoryReminderMock,
}));

vi.mock("@calcom/features/ee/billing/credit-service", () => ({
  CreditService: class {
    hasAvailableCredits() {
      return Promise.resolve(true);
    }
  },
}));

vi.mock("@calcom/features/ee/workflows/lib/service/WorkflowService", () => ({
  WorkflowService: {
    scheduleWorkflowsForNewBooking: scheduleForNewBookingMock,
    scheduleWorkflowsFilteredByTriggerEvent: scheduleFilteredMock,
  },
}));

const evt = {
  title: "Meeting",
  startTime: "2050-01-01T00:00:00.000Z",
  endTime: "2050-01-01T00:30:00.000Z",
  uid: "original",
  attendeeSeatId: "seat-1",
  attendees: [],
} as unknown as CalendarEvent;

const makeBooking = (overrides: Partial<ConfirmedBooking> = {}): ConfirmedBooking => ({
  id: 1,
  description: null,
  location: null,
  attendees: [],
  startTime: new Date("2050-02-01T10:00:00.000Z"),
  endTime: new Date("2050-02-01T10:30:00.000Z"),
  uid: "booking-1",
  smsReminderNumber: "+100",
  cancellationReason: "moved",
  metadata: null,
  customInputs: null,
  title: "Meeting",
  responses: {},
  eventType: {
    bookingFields: null,
    slug: "intro",
    schedulingType: null,
    hosts: [{ user: { email: "host@example.com", destinationCalendar: { primaryEmail: "p@example.com" } } }],
    owner: { hideBranding: true },
  },
  ...overrides,
});

const workflows: Workflow[] = [];
const spanContext = { traceId: "t", spanId: "s", operation: "op" } as TraceContext;

describe("buildCalendarEventForConfirmedBooking", () => {
  it("uses the confirmed booking's times, uid and event type", () => {
    const result = buildCalendarEventForConfirmedBooking({
      evt,
      updatedBooking: makeBooking(),
      meetingUrl: "https://meet",
      bookerUrl: "https://cal.com",
    });

    expect(result).toMatchObject({
      title: "Meeting",
      rescheduleReason: "moved",
      metadata: { videoCallUrl: "https://meet" },
      eventType: { slug: "intro", schedulingType: null },
      bookerUrl: "https://cal.com",
      startTime: "2050-02-01T10:00:00.000Z",
      endTime: "2050-02-01T10:30:00.000Z",
      uid: "booking-1",
    });
  });

  it("defaults the slug and reschedule reason", () => {
    const result = buildCalendarEventForConfirmedBooking({
      evt,
      updatedBooking: makeBooking({ eventType: null, cancellationReason: null }),
      meetingUrl: "",
      bookerUrl: "",
    });

    expect(result.eventType.slug).toBe("");
    expect(result.rescheduleReason).toBeNull();
  });
});

describe("scheduleWorkflowsForConfirmedBookings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseArgs = {
    evt,
    meetingUrl: "https://meet",
    bookerUrl: "https://cal.com",
    workflows,
    emailsEnabled: true,
    spanContext,
  };

  it("schedules reminders and workflows for every booking, flagging only the first", async () => {
    await scheduleWorkflowsForConfirmedBookings({
      ...baseArgs,
      updatedBookings: [makeBooking(), makeBooking({ id: 2, uid: "booking-2" })],
      eventTypeMetadata: {},
    });

    expect(scheduleMandatoryReminderMock).toHaveBeenCalledTimes(2);
    expect(scheduleMandatoryReminderMock.mock.calls[0][0]).toMatchObject({
      requiresConfirmation: false,
      hideBranding: true,
      seatReferenceUid: "seat-1",
      isPlatformNoEmail: false,
      traceContext: spanContext,
    });
    expect(scheduleForNewBookingMock).toHaveBeenCalledTimes(2);
    expect(scheduleForNewBookingMock.mock.calls[0][0]).toMatchObject({
      smsReminderNumber: "+100",
      isConfirmedByDefault: true,
      isNormalBookingOrFirstRecurringSlot: true,
      isRescheduleEvent: false,
    });
    expect(scheduleForNewBookingMock.mock.calls[1][0]).toMatchObject({
      isNormalBookingOrFirstRecurringSlot: false,
      calendarEvent: expect.objectContaining({ uid: "booking-2" }),
    });
  });

  it("skips the mandatory reminder when all attendee emails are disabled", async () => {
    await scheduleWorkflowsForConfirmedBookings({
      ...baseArgs,
      updatedBookings: [makeBooking()],
      eventTypeMetadata: { disableStandardEmails: { all: { attendee: true } } },
    });

    expect(scheduleMandatoryReminderMock).not.toHaveBeenCalled();
    expect(scheduleForNewBookingMock).toHaveBeenCalledTimes(1);
  });

  it("marks platform bookings without emails", async () => {
    await scheduleWorkflowsForConfirmedBookings({
      ...baseArgs,
      emailsEnabled: false,
      platformClientParams: { platformClientId: "client" },
      updatedBookings: [makeBooking()],
      eventTypeMetadata: {},
    });

    expect(scheduleMandatoryReminderMock.mock.calls[0][0].isPlatformNoEmail).toBe(true);
  });

  it("swallows errors", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new Error("boom");
    scheduleMandatoryReminderMock.mockRejectedValueOnce(error);

    await expect(
      scheduleWorkflowsForConfirmedBookings({
        ...baseArgs,
        updatedBookings: [makeBooking()],
        eventTypeMetadata: {},
      })
    ).resolves.toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith(error);
    expect(scheduleForNewBookingMock).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});

describe("buildCalendarEventForPaidWorkflow", () => {
  it("maps hosts from the first booking", () => {
    const result = buildCalendarEventForPaidWorkflow({
      evt,
      firstBooking: makeBooking(),
      meetingUrl: "https://meet",
      bookerUrl: "https://cal.com",
    });

    expect(result).toMatchObject({
      eventType: {
        slug: "intro",
        hosts: [
          { user: { email: "host@example.com", destinationCalendar: { primaryEmail: "p@example.com" } } },
        ],
      },
      bookerUrl: "https://cal.com",
      metadata: { videoCallUrl: "https://meet" },
    });
  });

  it("defaults hosts and slug when the event type is missing", () => {
    const result = buildCalendarEventForPaidWorkflow({
      evt,
      firstBooking: makeBooking({ eventType: null }),
      meetingUrl: "",
      bookerUrl: "",
    });

    expect(result.eventType).toEqual({ slug: "", schedulingType: undefined, hosts: [] });
  });
});

describe("scheduleBookingPaidWorkflows", () => {
  const tracingLogger = { error: vi.fn() } as unknown as TracingLogger;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("schedules BOOKING_PAID workflows", async () => {
    await scheduleBookingPaidWorkflows({
      updatedBookings: [makeBooking()],
      evt,
      meetingUrl: "https://meet",
      bookerUrl: "https://cal.com",
      workflows,
      smsReminderNumber: "+200",
      tracingLogger,
    });

    expect(scheduleFilteredMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workflows,
        smsReminderNumber: "+200",
        hideBranding: true,
        triggers: [WorkflowTriggerEvents.BOOKING_PAID],
      })
    );
  });

  it("logs errors, including when there is no confirmed booking", async () => {
    await scheduleBookingPaidWorkflows({
      updatedBookings: [],
      evt,
      meetingUrl: "",
      bookerUrl: "",
      workflows,
      smsReminderNumber: null,
      tracingLogger,
    });

    expect(scheduleFilteredMock).not.toHaveBeenCalled();
    expect(tracingLogger.error).toHaveBeenCalledWith(
      "Error while scheduling workflow reminders for booking paid",
      expect.any(String)
    );
  });
});
