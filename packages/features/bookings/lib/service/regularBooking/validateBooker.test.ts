import { verifyCodeUnAuthenticated } from "@calcom/features/auth/lib/verifyCodeUnAuthenticated";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { HttpError } from "@calcom/lib/http-error";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { checkActiveBookingsLimitForBooker } from "../../handleNewBooking/checkActiveBookingsLimitForBooker";
import { checkIfBookerEmailIsBlocked } from "../../handleNewBooking/checkIfBookerEmailIsBlocked";
import {
  assertBookerEmailNotBlocked,
  checkActiveBookingsLimitForNewBooking,
  verifyBookerEmailCode,
} from "./validateBooker";

vi.mock("@calcom/features/auth/lib/verifyCodeUnAuthenticated", () => ({
  verifyCodeUnAuthenticated: vi.fn(),
}));

vi.mock("../../handleNewBooking/checkIfBookerEmailIsBlocked", () => ({
  checkIfBookerEmailIsBlocked: vi.fn(),
}));

vi.mock("../../handleNewBooking/checkActiveBookingsLimitForBooker", () => ({
  checkActiveBookingsLimitForBooker: vi.fn(),
}));

describe("validateBooker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("assertBookerEmailNotBlocked", () => {
    it("resolves when booker email is not blocked", async () => {
      vi.mocked(checkIfBookerEmailIsBlocked).mockResolvedValue(undefined);

      await expect(
        assertBookerEmailNotBlocked({
          loggedInUserId: 1,
          bookerEmail: "booker@example.com",
          verificationCode: "123456",
          isReschedule: false,
        })
      ).resolves.toBeUndefined();

      expect(checkIfBookerEmailIsBlocked).toHaveBeenCalledWith({
        loggedInUserId: 1,
        bookerEmail: "booker@example.com",
        verificationCode: "123456",
        isReschedule: false,
      });
    });

    it("wraps ErrorWithCode in a 403 HttpError preserving message", async () => {
      vi.mocked(checkIfBookerEmailIsBlocked).mockRejectedValue(
        new ErrorWithCode(ErrorCode.BookerLimitExceeded, "blocked_email_message")
      );

      await expect(
        assertBookerEmailNotBlocked({
          bookerEmail: "blocked@example.com",
          isReschedule: false,
        })
      ).rejects.toMatchObject({
        statusCode: 403,
        message: "blocked_email_message",
      });
    });

    it("rethrows non-ErrorWithCode errors as-is", async () => {
      const unexpected = new Error("db_down");
      vi.mocked(checkIfBookerEmailIsBlocked).mockRejectedValue(unexpected);

      await expect(
        assertBookerEmailNotBlocked({
          bookerEmail: "booker@example.com",
          isReschedule: false,
        })
      ).rejects.toBe(unexpected);
    });
  });

  describe("checkActiveBookingsLimitForNewBooking", () => {
    it("skips limit check when rescheduleUid is provided", async () => {
      await checkActiveBookingsLimitForNewBooking({
        rescheduleUid: "reschedule-123",
        eventTypeId: 10,
        maxActiveBookingsPerBooker: 1,
        bookerEmail: "booker@example.com",
        bookingStart: "2026-05-01T10:00:00.000Z",
        offerToRescheduleLastBooking: false,
      });

      expect(checkActiveBookingsLimitForBooker).not.toHaveBeenCalled();
    });

    it("delegates to checkActiveBookingsLimitForBooker for new bookings", async () => {
      vi.mocked(checkActiveBookingsLimitForBooker).mockResolvedValue(undefined);

      await checkActiveBookingsLimitForNewBooking({
        rescheduleUid: undefined,
        eventTypeId: 10,
        maxActiveBookingsPerBooker: 2,
        bookerEmail: "booker@example.com",
        bookingStart: "2026-05-01T10:00:00.000Z",
        offerToRescheduleLastBooking: true,
      });

      expect(checkActiveBookingsLimitForBooker).toHaveBeenCalledWith({
        eventTypeId: 10,
        maxActiveBookingsPerBooker: 2,
        bookerEmail: "booker@example.com",
        bookingStartTime: new Date("2026-05-01T10:00:00Z"),
        offerToRescheduleLastBooking: true,
      });
    });
  });

  describe("verifyBookerEmailCode", () => {
    it("skips verification when not required", async () => {
      await verifyBookerEmailCode({
        requiresBookerEmailVerification: false,
        bookerEmail: "booker@example.com",
      });

      expect(verifyCodeUnAuthenticated).not.toHaveBeenCalled();
    });

    it("skips verification when rescheduling", async () => {
      await verifyBookerEmailCode({
        requiresBookerEmailVerification: true,
        rescheduleUid: "uid-123",
        bookerEmail: "booker@example.com",
      });

      expect(verifyCodeUnAuthenticated).not.toHaveBeenCalled();
    });

    it("throws 400 email_verification_required when code is missing", async () => {
      await expect(
        verifyBookerEmailCode({
          requiresBookerEmailVerification: true,
          bookerEmail: "booker@example.com",
        })
      ).rejects.toEqual(
        new HttpError({
          statusCode: 400,
          message: "email_verification_required",
        })
      );
    });

    it("throws 400 invalid_verification_code when verification fails", async () => {
      vi.mocked(verifyCodeUnAuthenticated).mockRejectedValue(new Error("mismatch"));

      await expect(
        verifyBookerEmailCode({
          requiresBookerEmailVerification: true,
          verificationCode: "000000",
          bookerEmail: "booker@example.com",
        })
      ).rejects.toEqual(
        new HttpError({
          statusCode: 400,
          message: "invalid_verification_code",
        })
      );
    });

    it("resolves when verification succeeds", async () => {
      vi.mocked(verifyCodeUnAuthenticated).mockResolvedValue(true);

      await expect(
        verifyBookerEmailCode({
          requiresBookerEmailVerification: true,
          verificationCode: "123456",
          bookerEmail: "booker@example.com",
        })
      ).resolves.toBeUndefined();

      expect(verifyCodeUnAuthenticated).toHaveBeenCalledWith("booker@example.com", "123456");
    });
  });
});
