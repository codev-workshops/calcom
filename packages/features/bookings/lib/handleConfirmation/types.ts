import type { Workflow } from "@calcom/features/ee/workflows/lib/types";
import type getOrgIdFromMemberOrTeamId from "@calcom/lib/getOrgIdFromMemberOrTeamId";
import type { getTeamIdFromEventType } from "@calcom/lib/getTeamIdFromEventType";
import type { distributedTracing } from "@calcom/lib/tracing/factory";
import type { Prisma } from "@calcom/prisma/client";
import type { SchedulingType } from "@calcom/prisma/enums";

export type TracingLogger = ReturnType<typeof distributedTracing.getTracingLogger>;

export type ConfirmedBooking = {
  id: number;
  description: string | null;
  location: string | null;
  attendees: {
    name: string;
    email: string;
    phoneNumber?: string | null;
  }[];
  startTime: Date;
  endTime: Date;
  uid: string;
  smsReminderNumber: string | null;
  cancellationReason?: string | null;
  metadata: Prisma.JsonValue | null;
  customInputs: Prisma.JsonValue;
  title: string;
  responses: Prisma.JsonValue;
  eventType: {
    bookingFields: Prisma.JsonValue | null;
    slug: string;
    schedulingType: SchedulingType | null;
    hosts: {
      user: {
        email: string;
        destinationCalendar?: {
          primaryEmail: string | null;
        } | null;
      };
    }[];
    owner: {
      hideBranding?: boolean | null;
    } | null;
  } | null;
};

export type HandleConfirmationBooking = {
  startTime: Date;
  id: number;
  uid: string;
  eventType: {
    currency: string;
    description: string | null;
    id: number;
    length: number;
    price: number;
    requiresConfirmation: boolean;
    metadata?: Prisma.JsonValue;
    title: string;
    team?: {
      parentId: number | null;
    } | null;
    teamId?: number | null;
    parentId?: number | null;
    parent?: {
      teamId: number | null;
    } | null;
    workflows?: {
      workflow: Workflow;
    }[];
  } | null;
  metadata?: Prisma.JsonValue;
  eventTypeId: number | null;
  smsReminderNumber: string | null;
  userId: number | null;
  location: string | null;
};

export type ConfirmationEventType = HandleConfirmationBooking["eventType"];

export type WebhookOwnership = {
  userId: number | null;
  teamId: Awaited<ReturnType<typeof getTeamIdFromEventType>>;
  orgId: Awaited<ReturnType<typeof getOrgIdFromMemberOrTeamId>>;
};
