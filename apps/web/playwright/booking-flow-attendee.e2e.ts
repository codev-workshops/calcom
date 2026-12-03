import { formatToLocalizedDate, formatToLocalizedTime } from "@calcom/lib/dayjs";
import prisma from "@calcom/prisma";
import { expect } from "@playwright/test";

import { test } from "./lib/fixtures";
import { bookTimeSlot } from "./lib/testUtils";

test.describe.configure({ mode: "parallel" });

test.use({ video: "on" });

test.afterEach(async ({ users }) => {
  await users.deleteAll();
});

test.describe("Attendee booking flow", () => {
  test("books a public event type and sees booked details on the success page", async ({ page, users }) => {
    const organizerName = "Booking Flow Organizer";
    const attendeeName = "Booking Flow Attendee";
    const attendeeEmail = `booking-flow-attendee-${Date.now()}@example.com`;
    const eventSlug = "30-min";
    const eventTitle = "30 min";

    const organizer = await users.create({ name: organizerName });

    await page.goto(`/${organizer.username}/${eventSlug}`);

    await page.getByTestId("incrementMonth").click();
    await page.locator('[data-testid="day"][data-disabled="false"]').first().click();

    const firstSlot = page.locator('[data-testid="time"]').first();
    await expect(firstSlot).toBeVisible();
    const selectedSlotTime = await firstSlot.getAttribute("data-time");
    expect(selectedSlotTime).toBeTruthy();
    await firstSlot.click();

    await bookTimeSlot(page, { name: attendeeName, email: attendeeEmail });

    await page.waitForURL((url) => url.pathname.startsWith("/booking/"));
    const successPage = page.getByTestId("success-page");
    await expect(successPage).toBeVisible();

    await expect(page.getByTestId("booking-title")).toHaveText(
      `${eventTitle} between ${organizerName} and ${attendeeName}`
    );
    await expect(page.getByTestId(`attendee-name-${attendeeName}`)).toHaveText(attendeeName);
    await expect(page.getByTestId(`attendee-email-${attendeeEmail}`)).toHaveText(attendeeEmail);
    await expect(page.getByTestId("booking-host-name")).toHaveText(organizerName);

    const bookingUid = new URL(page.url()).pathname.split("/").pop();
    const booking = await prisma.booking.findUniqueOrThrow({
      where: { uid: bookingUid },
      select: { startTime: true, attendees: { select: { name: true, email: true } } },
    });
    expect(booking.startTime.toISOString()).toBe(new Date(selectedSlotTime as string).toISOString());
    expect(booking.attendees).toEqual([{ name: attendeeName, email: attendeeEmail }]);

    const attendeeTimeZone = "Europe/London";
    const expectedDate = formatToLocalizedDate(booking.startTime, "en", "full", attendeeTimeZone);
    const expectedTime = formatToLocalizedTime({
      date: booking.startTime,
      locale: "en",
      hour12: true,
      timeZone: attendeeTimeZone,
    });
    await expect(successPage).toContainText(expectedDate);
    await expect(successPage).toContainText(expectedTime);
  });
});
