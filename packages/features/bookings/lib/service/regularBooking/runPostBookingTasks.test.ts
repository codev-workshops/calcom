import { beforeEach, describe, expect, it, vi } from "vitest";

import { type PostBookingTasksParams, runPostBookingTasks } from "./runPostBookingTasks";

const { mockScheduleMandatoryReminder, mockScheduleWorkflows, mockScheduleNoShow, mockAnalytics, constants } =
  vi.hoisted(() => ({
    mockScheduleMandatoryReminder: vi.fn(),
    mockScheduleWorkflows: vi.fn(),
    mockScheduleNoShow: vi.fn(),
    mockAnalytics: vi.fn(),
    constants: { ENABLE_ASYNC_TASKER: true },
  }));

vi.mock("@calcom/ee/workflows/lib/reminders/scheduleMandatoryReminder", () => ({
  scheduleMandatoryReminder: mockScheduleMandatoryReminder,
}));
vi.mock("@calcom/features/ee/billing/credit-service", () => ({
  CreditService: class {
    hasAvailableCredits = vi.fn();
  },
}));
vi.mock("@calcom/features/ee/workflows/lib/service/WorkflowService", () => ({
  WorkflowService: { scheduleWorkflowsForNewBooking: mockScheduleWorkflows },
}));
vi.mock("../../handleNewBooking/scheduleNoShowTriggers", () => ({
  scheduleNoShowTriggers: mockScheduleNoShow,
}));
vi.mock("@calcom/features/tasker/tasks/analytics/handleAnalyticsEvents", () => ({
  handleAnalyticsEvents: mockAnalytics,
}));
vi.mock("@calcom/lib/constants", () => ({
  get ENABLE_ASYNC_TASKER() {
    return constants.ENABLE_ASYNC_TASKER;
  },
}));

function buildParams(overrides: Partial<PostBookingTasksParams> = {}) {
  const params = {
    booking: { id: 1, uid: "uid-1", startTime: new Date(), location: "loc", metadata: { a: 1 } },
    evt: { title: "Meeting", location: "loc", attendeeSeatId: undefined },
    eventType: { slug: "slug", schedulingType: null, hosts: [], metadata: null, owner: null },
    metadata: { videoCallUrl: "https://meet.example.com" },
    referencesToCreate: [{ type: "google_calendar", uid: "ref" }],
    rescheduleReason: undefined,
    bookerUrl: "https://cal.example.com",
    workflows: [],
    smsReminderNumber: undefined,
    isConfirmedByDefault: true,
    isNormalBookingOrFirstRecurringSlot: true,
    rescheduleUid: undefined,
    noEmail: false,
    isDryRun: false,
    noShow: { triggerForUser: true, organizerUserId: 2, eventTypeId: 10, teamId: null, orgId: 3 },
    analytics: {
      credentials: [],
      rawBookingData: {},
      bookingInfo: { name: "Booker", email: "booker@example.com" },
      isTeamEventType: false,
    },
    tasker: {
      action: "BOOKING_CONFIRMED",
      conferenceCredentialId: undefined,
      platformClientId: undefined,
      platformRescheduleUrl: undefined,
      platformCancelUrl: undefined,
      platformBookingUrl: undefined,
      isRescheduledByBooker: false,
    },
    prismaClient: { booking: { update: vi.fn() } },
    featuresRepository: { checkIfTeamHasFeature: vi.fn().mockResolvedValue(true) },
    bookingEmailAndSmsTasker: { send: vi.fn() },
    traceContext: {},
    logger: { error: vi.fn() },
    ...overrides,
  };
  return params as unknown as PostBookingTasksParams & {
    prismaClient: { booking: { update: ReturnType<typeof vi.fn> } };
    featuresRepository: { checkIfTeamHasFeature: ReturnType<typeof vi.fn> };
    bookingEmailAndSmsTasker: { send: ReturnType<typeof vi.fn> };
    logger: { error: ReturnType<typeof vi.fn> };
  };
}

describe("runPostBookingTasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    constants.ENABLE_ASYNC_TASKER = true;
  });

  it("saves references, schedules reminders and triggers, then sends analytics and the async task in order", async () => {
    const params = buildParams();
    await runPostBookingTasks(params);

    expect(params.prismaClient.booking.update).toHaveBeenCalledWith({
      where: { uid: "uid-1" },
      data: {
        location: "loc",
        metadata: { a: 1, videoCallUrl: "https://meet.example.com" },
        references: { createMany: { data: [{ type: "google_calendar", uid: "ref" }] } },
      },
    });
    expect(mockScheduleMandatoryReminder).toHaveBeenCalledWith(
      expect.objectContaining({ requiresConfirmation: false, isPlatformNoEmail: false })
    );
    expect(mockScheduleWorkflows).toHaveBeenCalledWith(
      expect.objectContaining({ isRescheduleEvent: false, isConfirmedByDefault: true })
    );
    expect(mockScheduleNoShow).toHaveBeenCalledWith(
      expect.objectContaining({ organizerUser: { id: 2 }, eventTypeId: 10, orgId: 3 })
    );
    expect(mockAnalytics).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingInfo: { name: "Booker", email: "booker@example.com", eventName: "Cal.com lead" },
      })
    );
    expect(params.featuresRepository.checkIfTeamHasFeature).toHaveBeenCalledWith(
      3,
      "booking-email-sms-tasker"
    );
    expect(params.bookingEmailAndSmsTasker.send).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "BOOKING_CONFIRMED",
        payload: expect.objectContaining({ bookingId: 1 }),
      })
    );

    const order = [
      params.prismaClient.booking.update,
      mockScheduleMandatoryReminder,
      mockScheduleWorkflows,
      mockScheduleNoShow,
      mockAnalytics,
      params.bookingEmailAndSmsTasker.send,
    ].map((fn) => fn.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("skips database writes, analytics and the async task on dry runs", async () => {
    const params = buildParams({ isDryRun: true });
    await runPostBookingTasks(params);
    expect(params.prismaClient.booking.update).not.toHaveBeenCalled();
    expect(mockScheduleMandatoryReminder).toHaveBeenCalled();
    expect(mockAnalytics).not.toHaveBeenCalled();
    expect(params.bookingEmailAndSmsTasker.send).not.toHaveBeenCalled();
  });

  it("skips standard reminders, no-show triggers and the async task when not applicable", async () => {
    const params = buildParams({
      isConfirmedByDefault: false,
      noEmail: true,
      eventType: {
        slug: "slug",
        schedulingType: null,
        hosts: [],
        metadata: { disableStandardEmails: { all: { attendee: true } } },
        owner: null,
      } as unknown as PostBookingTasksParams["eventType"],
    });
    await runPostBookingTasks(params);
    expect(mockScheduleMandatoryReminder).not.toHaveBeenCalled();
    expect(mockScheduleNoShow).not.toHaveBeenCalled();
    expect(mockAnalytics).toHaveBeenCalled();
    expect(params.featuresRepository.checkIfTeamHasFeature).not.toHaveBeenCalled();
  });

  it("logs failures of each best-effort step and continues", async () => {
    const params = buildParams();
    params.prismaClient.booking.update.mockRejectedValue(new Error("db"));
    mockScheduleWorkflows.mockRejectedValue(new Error("workflows"));
    mockScheduleNoShow.mockRejectedValue(new Error("no-show"));
    const taskerError = new Error("tasker");
    params.bookingEmailAndSmsTasker.send.mockRejectedValue(taskerError);

    await runPostBookingTasks(params);

    expect(params.logger.error).toHaveBeenCalledWith(
      "Error while creating booking references",
      expect.any(String)
    );
    expect(params.logger.error).toHaveBeenCalledWith(
      "Error while scheduling workflow reminders",
      expect.any(String)
    );
    expect(params.logger.error).toHaveBeenCalledWith(
      "Error while scheduling no show triggers",
      expect.any(String)
    );
    expect(params.logger.error).toHaveBeenCalledWith("bookingEmailAndSmsTasker error:", taskerError);
    expect(mockAnalytics).toHaveBeenCalled();
  });
});
