import type { CalendarEvent } from "@calcom/types/Calendar";
import type { CreateUpdateResult } from "@calcom/types/EventManager";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getCreatedEventMetadata,
  getMeetingUrl,
  haveAllCalendarEventsFailed,
  scheduleCalendarEvents,
} from "./calendarEvents";

const { createMock, eventManagerCtor, getVideoCallUrlFromCalEventMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  eventManagerCtor: vi.fn(),
  getVideoCallUrlFromCalEventMock: vi.fn(),
}));

vi.mock("@calcom/features/bookings/lib/EventManager", () => ({
  default: class {
    constructor(...args: unknown[]) {
      eventManagerCtor(...args);
    }
    create = createMock;
  },
  placeholderCreatedEvent: { results: [], referencesToCreate: [] },
}));

vi.mock("@calcom/lib/CalEventParser", () => ({
  getVideoCallUrlFromCalEvent: getVideoCallUrlFromCalEventMock,
}));

const evt = { title: "Meeting", attendees: [] } as unknown as CalendarEvent;
const user = {
  id: 1,
  email: "o@example.com",
  credentials: [],
  destinationCalendar: null,
} as unknown as Parameters<typeof scheduleCalendarEvents>[0]["user"];

type Results = CreateUpdateResult["results"];

describe("scheduleCalendarEvents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates calendar events by default", async () => {
    const created = { results: [{ success: true }], referencesToCreate: [{ type: "x" }] };
    createMock.mockResolvedValue(created);

    const result = await scheduleCalendarEvents({ user, evt, eventTypeMetadata: {} });

    expect(eventManagerCtor).toHaveBeenCalledWith(user, undefined);
    expect(createMock).toHaveBeenCalledWith(evt);
    expect(result).toBe(created);
  });

  it("returns the placeholder without creating events when calendar events are disabled", async () => {
    const result = await scheduleCalendarEvents({
      user,
      evt,
      eventTypeMetadata: {},
      platformClientParams: { areCalendarEventsEnabled: false },
    });

    expect(eventManagerCtor).toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(result).toEqual({ results: [], referencesToCreate: [] });
  });
});

describe("haveAllCalendarEventsFailed", () => {
  it("is false for no results", () => {
    expect(haveAllCalendarEventsFailed([])).toBe(false);
  });

  it("is true only when every result failed", () => {
    expect(haveAllCalendarEventsFailed([{ success: false }, { success: false }] as Results)).toBe(true);
    expect(haveAllCalendarEventsFailed([{ success: false }, { success: true }] as Results)).toBe(false);
  });
});

describe("getCreatedEventMetadata", () => {
  it("returns an empty object for no results", () => {
    expect(getCreatedEventMetadata([])).toEqual({});
  });

  it("copies the first created event's conferencing data", () => {
    const results = [
      {
        success: true,
        createdEvent: {
          hangoutLink: "https://meet",
          conferenceData: { id: "c" },
          entryPoints: [{ uri: "u" }],
        },
      },
      { success: true, createdEvent: { hangoutLink: "https://other" } },
    ] as unknown as Results;

    expect(getCreatedEventMetadata(results)).toEqual({
      hangoutLink: "https://meet",
      conferenceData: { id: "c" },
      entryPoints: [{ uri: "u" }],
    });
  });
});

describe("getMeetingUrl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("prefers the calendar event's video call url", () => {
    getVideoCallUrlFromCalEventMock.mockReturnValue("https://from-event");
    expect(getMeetingUrl(evt, { hangoutLink: "https://meet" })).toBe("https://from-event");
  });

  it("falls back to the hangout link, then videoCallData url, then empty string", () => {
    getVideoCallUrlFromCalEventMock.mockReturnValue("");
    expect(getMeetingUrl(evt, { hangoutLink: "https://meet" })).toBe("https://meet");
    const evtWithVideo = { ...evt, videoCallData: { url: "https://daily" } } as CalendarEvent;
    expect(getMeetingUrl(evtWithVideo, {})).toBe("https://daily");
    expect(getMeetingUrl(evt, {})).toBe("");
  });
});
