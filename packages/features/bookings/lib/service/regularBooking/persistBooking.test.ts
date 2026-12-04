import dayjs from "@calcom/dayjs";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { HttpError } from "@calcom/lib/http-error";
import { Prisma } from "@calcom/prisma/client";
import { SchedulingType } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  formatAvailabilitySnapshot,
  type PersistBookingParams,
  persistBooking,
  recordRoundRobinAssignmentReason,
  rethrowBookingSaveError,
  withBookingIdentifiers,
} from "./persistBooking";

const {
  mockCreateBooking,
  mockUpdateLastActiveAt,
  mockCriticalInfo,
  mockCrmOwnership,
  mockRoutingFormRoute,
} = vi.hoisted(() => ({
  mockCreateBooking: vi.fn(),
  mockUpdateLastActiveAt: vi.fn(),
  mockCriticalInfo: vi.fn(),
  mockCrmOwnership: vi.fn(),
  mockRoutingFormRoute: vi.fn(),
}));

vi.mock("../../handleNewBooking/createBooking", () => ({ createBooking: mockCreateBooking }));
vi.mock("@calcom/features/users/users.repository", () => ({
  UsersRepository: class {
    updateLastActiveAt = mockUpdateLastActiveAt;
  },
}));
vi.mock("@calcom/lib/logger.server", () => ({ criticalLogger: { info: mockCriticalInfo } }));
vi.mock("@calcom/features/ee/round-robin/assignmentReason/AssignmentReasonRecorder", () => ({
  default: { CRMOwnership: mockCrmOwnership, routingFormRoute: mockRoutingFormRoute },
}));

const baseEvt = {
  type: "30min",
  bookerUrl: "https://cal.example.com",
  title: "Meeting",
  startTime: "2026-05-01T10:00:00.000Z",
  endTime: "2026-05-01T10:30:00.000Z",
  organizer: {
    email: "organizer@example.com",
    name: "Organizer",
    timeZone: "UTC",
    language: { locale: "en" },
  },
  attendees: [],
} as unknown as CalendarEvent;

const reasonParams = {
  schedulingType: SchedulingType.ROUND_ROBIN,
  contactOwnerEmail: null,
  teamId: 5,
  organizerUserId: 1,
  isRerouting: false,
};

function buildParams(overrides: Partial<PersistBookingParams> = {}) {
  return {
    createBookingParams: { evt: baseEvt },
    prismaClient: { bookingSeat: { create: vi.fn() } },
    availableUsers: [],
    organizerSelectedCalendars: [{ id: "cal-1" }],
    assignmentReason: { ...reasonParams, schedulingType: null },
    seat: null,
    eventTypeId: 10,
    logger: { error: vi.fn() },
    ...overrides,
  } as unknown as PersistBookingParams;
}

const uniqueConstraintError = () =>
  new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });

describe("formatAvailabilitySnapshot", () => {
  it("serialises date ranges to ISO strings", () => {
    const start = dayjs.utc("2026-05-01T10:00:00Z");
    const end = dayjs.utc("2026-05-01T11:00:00Z");
    expect(
      formatAvailabilitySnapshot({ dateRanges: [{ start, end }], oooExcludedDateRanges: [{ start, end }] })
    ).toEqual({
      dateRanges: [{ start: "2026-05-01T10:00:00.000Z", end: "2026-05-01T11:00:00.000Z" }],
      oooExcludedDateRanges: [{ start: "2026-05-01T10:00:00.000Z", end: "2026-05-01T11:00:00.000Z" }],
    });
  });
});

describe("recordRoundRobinAssignmentReason", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does nothing for non round-robin events", async () => {
    await expect(
      recordRoundRobinAssignmentReason({
        ...reasonParams,
        schedulingType: SchedulingType.COLLECTIVE,
        bookingId: 1,
      })
    ).resolves.toBeUndefined();
    expect(mockCrmOwnership).not.toHaveBeenCalled();
    expect(mockRoutingFormRoute).not.toHaveBeenCalled();
  });

  it("records CRM ownership when CRM owner data is present", async () => {
    mockCrmOwnership.mockResolvedValue({ reasonEnum: "SALESFORCE_ASSIGNMENT", reasonString: "owner" });
    const result = await recordRoundRobinAssignmentReason({
      ...reasonParams,
      bookingId: 7,
      crmOwnerRecordType: "Contact",
      crmAppSlug: "salesforce",
      contactOwnerEmail: "owner@example.com",
      routingFormResponseId: 3,
      crmRecordId: "rec-1",
    });
    expect(result).toEqual({ reasonEnum: "SALESFORCE_ASSIGNMENT", reasonString: "owner" });
    expect(mockCrmOwnership).toHaveBeenCalledWith({
      bookingId: 7,
      crmAppSlug: "salesforce",
      teamMemberEmail: "owner@example.com",
      recordType: "Contact",
      routingFormResponseId: 3,
      recordId: "rec-1",
    });
  });

  it("records the routing form route when there is a routing form response and a team", async () => {
    await recordRoundRobinAssignmentReason({
      ...reasonParams,
      bookingId: 7,
      routingFormResponseId: 3,
      isRerouting: true,
      rescheduledBy: "rerouter@example.com",
    });
    expect(mockRoutingFormRoute).toHaveBeenCalledWith({
      bookingId: 7,
      routingFormResponseId: 3,
      organizerId: 1,
      teamId: 5,
      isRerouting: true,
      reroutedByEmail: "rerouter@example.com",
    });
  });
});

describe("withBookingIdentifiers", () => {
  it("adds the booking uid and one-time password to the event", () => {
    const evt = withBookingIdentifiers(baseEvt, { uid: "booking-uid", oneTimePassword: "otp" });
    expect(evt.uid).toBe("booking-uid");
    expect(evt.oneTimePassword).toBe("otp");
  });
});

describe("persistBooking", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates the booking, updates the organizer and returns the event with booking identifiers", async () => {
    mockCreateBooking.mockResolvedValue({
      id: 1,
      uid: "uid-1",
      userId: 2,
      oneTimePassword: null,
      attendees: [],
    });
    const result = await persistBooking(buildParams());
    expect(mockUpdateLastActiveAt).toHaveBeenCalledWith(2);
    expect(mockCriticalInfo).toHaveBeenCalledWith("Booking created", {
      bookingUid: "uid-1",
      selectedCalendarIds: ["cal-1"],
      availabilitySnapshot: null,
    });
    expect(result.booking.id).toBe(1);
    expect(result.evt.uid).toBe("uid-1");
    expect(result.assignmentReason).toBeUndefined();
  });

  it("creates a booking seat for the booker on seated events", async () => {
    mockCreateBooking.mockResolvedValue({
      id: 1,
      uid: "uid-1",
      userId: null,
      oneTimePassword: null,
      attendees: [{ id: 9, email: "booker@example.com" }],
    });
    const create = vi.fn();
    const result = await persistBooking(
      buildParams({
        prismaClient: { bookingSeat: { create } } as unknown as PersistBookingParams["prismaClient"],
        seat: {
          bookerResponses: { email: "booker@example.com" },
          additionalNotes: "notes",
          responses: {},
          metadata: undefined,
        },
      })
    );
    expect(mockUpdateLastActiveAt).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data.attendee.connect).toEqual({ id: 9 });
    expect(result.evt.attendeeSeatId).toBe(create.mock.calls[0][0].data.referenceUid);
  });

  it("maps unique constraint violations to a BookingConflict 409", async () => {
    mockCreateBooking.mockRejectedValue(uniqueConstraintError());
    const params = buildParams();
    const error = await persistBooking(params).catch((e) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.statusCode).toBe(409);
    expect(error.message).toBe(ErrorCode.BookingConflict);
    expect(params.logger.error).toHaveBeenCalledWith(
      "Booking 10 failed",
      "Error when saving booking to db",
      expect.any(String)
    );
  });

  it("logs and rethrows other errors", async () => {
    mockCreateBooking.mockRejectedValue(new Error("db down"));
    const params = buildParams();
    await expect(persistBooking(params)).rejects.toThrow("db down");
    expect(params.logger.error).toHaveBeenCalledWith(
      "Booking 10 failed",
      "Error when saving booking to db",
      "db down"
    );
  });
});

describe("rethrowBookingSaveError", () => {
  it("logs the error and maps unique constraint violations to a BookingConflict 409", () => {
    const logger = { error: vi.fn() } as unknown as PersistBookingParams["logger"];
    const error = (() => {
      try {
        rethrowBookingSaveError(uniqueConstraintError(), 5, logger);
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect(logger.error).toHaveBeenCalledWith(
      "Booking 5 failed",
      "Error when saving booking to db",
      "unique"
    );
  });

  it("rethrows other errors as server errors", () => {
    const logger = { error: vi.fn() } as unknown as PersistBookingParams["logger"];
    expect(() => rethrowBookingSaveError(new Error("dry run failed"), 5, logger)).toThrow("dry run failed");
  });
});
