import { getUsernameList } from "@calcom/features/eventtypes/lib/defaultEvents";
import { shouldIgnoreContactOwner } from "@calcom/lib/bookings/routing/utils";
import { HttpError } from "@calcom/lib/http-error";
import type { PrismaClient } from "@calcom/prisma";
import type { SchedulingType } from "@calcom/prisma/enums";

export function resolveDynamicUserList(user: string | string[] | undefined): string[] {
  return Array.isArray(user) ? user : getUsernameList(user ?? "");
}

export function assertValidEventTypeForBooking<
  T extends { seatsPerTimeSlot: number | null; recurringEvent: unknown },
>(eventType: T | null | undefined): asserts eventType is T {
  if (!eventType) {
    throw new HttpError({
      statusCode: 404,
      message: "event_type_not_found",
    });
  }

  if (eventType.seatsPerTimeSlot && eventType.recurringEvent) {
    throw new HttpError({
      statusCode: 400,
      message: "recurring_event_seats_error",
    });
  }
}

export function isTeamSchedulingType(schedulingType: SchedulingType | null | undefined): boolean {
  return !!schedulingType && ["COLLECTIVE", "ROUND_ROBIN"].includes(schedulingType);
}

export function getEventTimeZone(eventType: {
  userId: number | null;
  schedule: { timeZone: string | null } | null;
  users: Array<{
    id: number;
    defaultScheduleId: number | null;
    schedules: Array<{ id: number; timeZone: string | null }>;
  }>;
}): string | null | undefined {
  const user = eventType.users.find((u) => u.id === eventType.userId);
  const userSchedule = user?.schedules.find((schedule) => schedule.id === user?.defaultScheduleId);
  return eventType.schedule?.timeZone ?? userSchedule?.timeZone;
}

export function resolveContactOwnerEmail({
  teamMemberEmail,
  skipContactOwner,
  rescheduleUid,
  routedTeamMemberIds,
}: {
  teamMemberEmail?: string | null;
  skipContactOwner?: boolean | null;
  rescheduleUid?: string | null;
  routedTeamMemberIds?: number[] | null;
}): {
  contactOwnerFromReq: string | null;
  contactOwnerEmail: string | null;
} {
  const contactOwnerFromReq = teamMemberEmail ?? null;

  const ignoreContactOwner = shouldIgnoreContactOwner({
    skipContactOwner: skipContactOwner ?? null,
    rescheduleUid: rescheduleUid ?? null,
    routedTeamMemberIds: routedTeamMemberIds ?? null,
  });

  return {
    contactOwnerFromReq,
    contactOwnerEmail: ignoreContactOwner ? null : contactOwnerFromReq,
  };
}

export async function loadRoutingFormResponse({
  routedTeamMemberIds,
  routingFormResponseId,
  prismaClient,
}: {
  routedTeamMemberIds?: number[] | null;
  routingFormResponseId?: number;
  prismaClient: Pick<PrismaClient, "app_RoutingForms_FormResponse">;
}) {
  if (!routedTeamMemberIds) {
    return null;
  }

  // routingFormResponseId could be 0 for dry run. So, we just avoid undefined value
  if (routingFormResponseId === undefined) {
    throw new HttpError({
      statusCode: 400,
      message: "Missing routingFormResponseId",
    });
  }

  return prismaClient.app_RoutingForms_FormResponse.findUnique({
    where: {
      id: routingFormResponseId,
    },
    select: {
      response: true,
      form: {
        select: {
          routes: true,
          fields: true,
        },
      },
      chosenRouteId: true,
    },
  });
}
