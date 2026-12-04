import { parseBookingLimit } from "@calcom/lib/intervalLimits/isBookingLimits";
import { parseDurationLimit } from "@calcom/lib/intervalLimits/isDurationLimits";

export type TeamForBookingLimits = {
  id: number;
  bookingLimits?: unknown;
  includeManagedEventsInLimits: boolean;
};

function hasLimitEntries(limits: unknown): limits is object {
  return !!limits && typeof limits === "object" && Object.keys(limits).length > 0;
}

export function parseEventTypeLimits(
  eventType: { bookingLimits?: unknown; durationLimits?: unknown } | null | undefined
) {
  const bookingLimits = eventType?.bookingLimits;
  const durationLimits = eventType?.durationLimits;
  return {
    bookingLimits: hasLimitEntries(bookingLimits) ? parseBookingLimit(bookingLimits) : null,
    durationLimits: hasLimitEntries(durationLimits) ? parseDurationLimit(durationLimits) : null,
  };
}

/** Prefetched team wins, then the event type's own team, then the parent's team if it counts managed events. */
export function resolveTeamForBookingLimits(
  initialTeam: TeamForBookingLimits | null | undefined,
  eventType:
    | {
        team?: TeamForBookingLimits | null;
        parent?: { team?: TeamForBookingLimits | null } | null;
      }
    | null
    | undefined
): TeamForBookingLimits | null {
  const parentTeam = eventType?.parent?.team;
  return initialTeam ?? eventType?.team ?? (parentTeam?.includeManagedEventsInLimits ? parentTeam : null);
}
