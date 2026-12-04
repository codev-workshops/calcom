import type { PrismaClient } from "@calcom/prisma";
import { BookingStatus } from "@calcom/prisma/enums";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { confirmBookings, confirmedBookingSelect } from "./confirmBookings";

const findManyMock = vi.fn();
const updateMock = vi.fn();
const prisma = { booking: { findMany: findManyMock, update: updateMock } } as unknown as PrismaClient;
const referencesToCreate = [{ type: "google_calendar", uid: "ref" }];

describe("confirmBookings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateMock.mockImplementation(({ where }: { where: { id: number } }) =>
      Promise.resolve({ id: where.id })
    );
  });

  it("accepts a single booking and merges the meeting url into its metadata", async () => {
    const result = await confirmBookings({
      prisma,
      bookingId: 7,
      bookingMetadata: { foo: "bar" },
      referencesToCreate,
      paid: true,
      meetingUrl: "https://meet",
    });

    expect(findManyMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 7 },
      data: {
        status: BookingStatus.ACCEPTED,
        references: { create: referencesToCreate },
        metadata: { foo: "bar", videoCallUrl: "https://meet" },
      },
      select: confirmedBookingSelect,
    });
    expect(result).toEqual([{ id: 7 }]);
  });

  it("treats non-object booking metadata as empty", async () => {
    await confirmBookings({
      prisma,
      bookingId: 7,
      bookingMetadata: undefined,
      referencesToCreate,
      meetingUrl: "",
    });

    expect(updateMock.mock.calls[0][0].data.metadata).toEqual({ videoCallUrl: "" });
  });

  it("accepts every pending booking of a recurring series", async () => {
    findManyMock.mockResolvedValue([
      { id: 1, metadata: { a: 1 } },
      { id: 2, metadata: null },
    ]);

    const result = await confirmBookings({
      prisma,
      recurringEventId: "rec-1",
      bookingId: 1,
      bookingMetadata: { ignored: true },
      referencesToCreate,
      paid: false,
      meetingUrl: "https://meet",
    });

    expect(findManyMock).toHaveBeenCalledWith({
      where: { recurringEventId: "rec-1", status: BookingStatus.PENDING },
    });
    expect(updateMock).toHaveBeenNthCalledWith(1, {
      where: { id: 1 },
      data: {
        status: BookingStatus.ACCEPTED,
        references: { create: referencesToCreate },
        paid: false,
        metadata: { a: 1, videoCallUrl: "https://meet" },
      },
      select: confirmedBookingSelect,
    });
    expect(updateMock.mock.calls[1][0].data.metadata).toEqual({ videoCallUrl: "https://meet" });
    expect(result).toEqual([{ id: 1 }, { id: 2 }]);
  });
});
