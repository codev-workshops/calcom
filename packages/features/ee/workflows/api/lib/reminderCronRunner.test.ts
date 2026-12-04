import process from "node:process";
import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prismaMock from "../../../../../../tests/libs/__mocks__/prismaMock";
import type { ReminderBooking } from "./reminderCronRunner";
import {
  getReminderBookerUrl,
  getReminderTargetAttendee,
  isAuthorizedCronRequest,
  runReminderCron,
} from "./reminderCronRunner";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}));

const { getBookerBaseUrl, getByReferenceUidWithAttendeeDetails } = vi.hoisted(() => ({
  getBookerBaseUrl: vi.fn(),
  getByReferenceUidWithAttendeeDetails: vi.fn(),
}));

vi.mock("@calcom/features/ee/organizations/lib/getBookerUrlServer", () => ({ getBookerBaseUrl }));

vi.mock("@calcom/features/bookings/repositories/BookingSeatRepository", () => ({
  BookingSeatRepository: class {
    getByReferenceUidWithAttendeeDetails = getByReferenceUidWithAttendeeDetails;
  },
}));

const CRON_API_KEY = "cron-key";

function buildRequest({ header, query }: { header?: string; query?: string } = {}): NextRequest {
  const url = new URL("https://app.cal.test/api/cron/workflows/x");
  if (query) url.searchParams.set("apiKey", query);
  const headers = new Headers();
  if (header) headers.set("authorization", header);
  return { headers, nextUrl: url } as unknown as NextRequest;
}

function buildBooking(overrides: Partial<ReminderBooking> = {}): ReminderBooking {
  return {
    attendees: [{ id: 1, name: "First", email: "first@example.com" }],
    user: { id: 7 },
    eventType: null,
    ...overrides,
  } as unknown as ReminderBooking;
}

describe("reminderCronRunner", () => {
  const originalKey = process.env.CRON_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_API_KEY = CRON_API_KEY;
  });

  afterEach(() => {
    process.env.CRON_API_KEY = originalKey;
  });

  describe("isAuthorizedCronRequest", () => {
    it("accepts the key from the authorization header", () => {
      expect(isAuthorizedCronRequest(buildRequest({ header: CRON_API_KEY }))).toBe(true);
    });

    it("falls back to the apiKey query parameter", () => {
      expect(isAuthorizedCronRequest(buildRequest({ query: CRON_API_KEY }))).toBe(true);
    });

    it("prefers the header over the query parameter", () => {
      expect(isAuthorizedCronRequest(buildRequest({ header: "wrong", query: CRON_API_KEY }))).toBe(false);
    });

    it("rejects a missing key", () => {
      expect(isAuthorizedCronRequest(buildRequest())).toBe(false);
    });
  });

  describe("runReminderCron", () => {
    function buildCallbacks(reminders: number[]) {
      const calls: string[] = [];
      return {
        calls,
        callbacks: {
          beforeFetch: vi.fn(async () => {
            calls.push("beforeFetch");
          }),
          fetchReminders: vi.fn(async () => {
            calls.push("fetch");
            return reminders;
          }),
          emptyResponse: vi.fn(() => {
            calls.push("empty");
            return { body: "empty" } as never;
          }),
          processReminder: vi.fn(async (reminder: number) => {
            calls.push(`process:${reminder}`);
          }),
          afterProcessing: vi.fn(async () => {
            calls.push("after");
          }),
          successResponse: vi.fn((processed: number[]) => {
            calls.push(`success:${processed.length}`);
            return { body: "success" } as never;
          }),
        },
      };
    }

    it("returns 401 without running any callback when unauthorized", async () => {
      const { calls, callbacks } = buildCallbacks([1]);

      const response = await runReminderCron(buildRequest({ header: "wrong" }), callbacks);

      expect(response).toEqual({ body: { message: "Not authenticated" }, status: 401 });
      expect(calls).toEqual([]);
    });

    it("returns the empty response when there is nothing to process", async () => {
      const { calls, callbacks } = buildCallbacks([]);

      const response = await runReminderCron(buildRequest({ header: CRON_API_KEY }), callbacks);

      expect(response).toEqual({ body: "empty" });
      expect(calls).toEqual(["beforeFetch", "fetch", "empty"]);
    });

    it("processes reminders sequentially in order before responding", async () => {
      const { calls, callbacks } = buildCallbacks([1, 2, 3]);

      const response = await runReminderCron(buildRequest({ header: CRON_API_KEY }), callbacks);

      expect(response).toEqual({ body: "success" });
      expect(calls).toEqual([
        "beforeFetch",
        "fetch",
        "process:1",
        "process:2",
        "process:3",
        "after",
        "success:3",
      ]);
      expect(callbacks.successResponse).toHaveBeenCalledWith([1, 2, 3]);
    });

    it("works without optional hooks", async () => {
      const { calls, callbacks } = buildCallbacks([1]);

      const response = await runReminderCron(buildRequest({ query: CRON_API_KEY }), {
        fetchReminders: callbacks.fetchReminders,
        emptyResponse: callbacks.emptyResponse,
        processReminder: callbacks.processReminder,
        successResponse: callbacks.successResponse,
      });

      expect(response).toEqual({ body: "success" });
      expect(calls).toEqual(["fetch", "process:1", "success:1"]);
    });

    it("propagates errors thrown by a reminder callback", async () => {
      const { callbacks } = buildCallbacks([1, 2]);
      callbacks.processReminder.mockRejectedValueOnce(new Error("boom"));

      await expect(runReminderCron(buildRequest({ header: CRON_API_KEY }), callbacks)).rejects.toThrow(
        "boom"
      );
      expect(callbacks.processReminder).toHaveBeenCalledTimes(1);
      expect(callbacks.successResponse).not.toHaveBeenCalled();
    });
  });

  describe("getReminderTargetAttendee", () => {
    it("returns the first attendee when there is no seat reference", async () => {
      const booking = buildBooking();

      await expect(getReminderTargetAttendee(booking, null)).resolves.toBe(booking.attendees[0]);
      expect(getByReferenceUidWithAttendeeDetails).not.toHaveBeenCalled();
    });

    it("returns the seat attendee for a seated reminder", async () => {
      const seatAttendee = { id: 2, name: "Seat", email: "seat@example.com" };
      getByReferenceUidWithAttendeeDetails.mockResolvedValue({ attendee: seatAttendee });

      await expect(getReminderTargetAttendee(buildBooking(), "seat-ref")).resolves.toBe(seatAttendee);
      expect(getByReferenceUidWithAttendeeDetails).toHaveBeenCalledWith("seat-ref");
    });

    it("falls back to the first attendee when the seat has no attendee", async () => {
      const booking = buildBooking();
      getByReferenceUidWithAttendeeDetails.mockResolvedValue(null);

      await expect(getReminderTargetAttendee(booking, "seat-ref")).resolves.toBe(booking.attendees[0]);
    });
  });

  describe("getReminderBookerUrl", () => {
    beforeEach(() => {
      getBookerBaseUrl.mockResolvedValue("https://org.cal.test");
    });

    it("prefers the team parent organization", async () => {
      prismaMock.profile.findFirst.mockResolvedValue({ organizationId: 5 } as never);

      const url = await getReminderBookerUrl(
        buildBooking({ eventType: { team: { parentId: 9 } } } as unknown as Partial<ReminderBooking>)
      );

      expect(url).toBe("https://org.cal.test");
      expect(prismaMock.profile.findFirst).toHaveBeenCalledWith({ where: { userId: 7 } });
      expect(getBookerBaseUrl).toHaveBeenCalledWith(9);
    });

    it("uses the organizer profile organization", async () => {
      prismaMock.profile.findFirst.mockResolvedValue({ organizationId: 5 } as never);

      await getReminderBookerUrl(buildBooking());

      expect(getBookerBaseUrl).toHaveBeenCalledWith(5);
    });

    it("passes null when no organization is found", async () => {
      prismaMock.profile.findFirst.mockResolvedValue(null);

      await getReminderBookerUrl(buildBooking());

      expect(getBookerBaseUrl).toHaveBeenCalledWith(null);
    });
  });
});
