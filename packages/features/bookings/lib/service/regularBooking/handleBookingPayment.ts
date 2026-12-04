import type { getPaymentAppData } from "@calcom/app-store/_utils/payments/getPaymentAppData";
import { handlePayment } from "@calcom/features/bookings/lib/handlePayment";
import { handleWebhookTrigger } from "@calcom/features/bookings/lib/handleWebhookTrigger";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import type { getAllWorkflowsFromEventType } from "@calcom/features/ee/workflows/lib/getAllWorkflowsFromEventType";
import { WorkflowService } from "@calcom/features/ee/workflows/lib/service/WorkflowService";
import type { GetSubscriberOptions } from "@calcom/features/webhooks/lib/getWebhooks";
import type { EventPayloadType } from "@calcom/features/webhooks/lib/sendPayload";
import { HttpError } from "@calcom/lib/http-error";
import type { TraceContext } from "@calcom/lib/tracing";
import type { PrismaClient } from "@calcom/prisma";
import type { Prisma } from "@calcom/prisma/client";
import { WebhookTriggerEvents, WorkflowTriggerEvents } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import type { Logger } from "tslog";
import type { getEventType } from "../../handleNewBooking/getEventType";
import type { UsersWithDelegationCredentials } from "../../handleNewBooking/loadAndValidateUsers";
import type { IEventTypePaymentCredentialType } from "../../handleNewBooking/types";
import type { CreatedBooking } from "./persistBooking";

type BookingEventType = Awaited<ReturnType<typeof getEventType>>;
type PaymentAppData = ReturnType<typeof getPaymentAppData>;

export async function findEventTypePaymentAppCredential({
  prismaClient,
  paymentAppData,
  organizerUserId,
}: {
  prismaClient: PrismaClient;
  paymentAppData: Pick<PaymentAppData, "credentialId" | "appId">;
  organizerUserId: number;
}) {
  // Load credentials.app.categories
  const credentialPaymentAppCategories = await prismaClient.credential.findMany({
    where: {
      ...(paymentAppData.credentialId ? { id: paymentAppData.credentialId } : { userId: organizerUserId }),
      app: {
        categories: {
          hasSome: ["payment"],
        },
      },
    },
    select: {
      key: true,
      appId: true,
      app: {
        select: {
          categories: true,
          dirName: true,
        },
      },
    },
  });
  const eventTypePaymentAppCredential = credentialPaymentAppCategories.find((credential) => {
    return credential.appId === paymentAppData.appId;
  });

  if (!eventTypePaymentAppCredential) {
    throw new HttpError({
      statusCode: 400,
      message: "Missing payment credentials",
    });
  }
  return eventTypePaymentAppCredential;
}

export type BookingPaymentParams = {
  booking: CreatedBooking;
  evt: CalendarEvent;
  eventType: BookingEventType;
  organizerUser: UsersWithDelegationCredentials[number];
  paymentAppData: PaymentAppData;
  prismaClient: PrismaClient;
  bookerName: string;
  bookerEmail: string;
  bookerPhoneNumber: string | null | undefined;
  language: string | undefined;
  isDryRun: boolean;
  webhook: {
    triggerForUser: number | boolean | null;
    eventTypeId: number;
    teamId: number | null | undefined;
    orgId: number | null | undefined;
    platformClientId: string | undefined;
    webhookData: EventPayloadType;
    traceContext: TraceContext;
  };
  workflow: {
    workflows: Awaited<ReturnType<typeof getAllWorkflowsFromEventType>>;
    smsReminderNumber: string | null | undefined;
    rescheduleReason: string | undefined;
    metadata: { videoCallUrl: string | undefined } | undefined;
    bookerUrl: string;
    isNormalBookingOrFirstRecurringSlot: boolean;
  };
  logger: Logger<unknown>;
};

async function schedulePaymentInitiatedWorkflows({
  evt,
  eventType,
  isDryRun,
  workflow,
  logger,
}: Pick<BookingPaymentParams, "evt" | "eventType" | "isDryRun" | "workflow" | "logger">) {
  try {
    const calendarEventForWorkflow = {
      ...evt,
      rescheduleReason: workflow.rescheduleReason,
      metadata: workflow.metadata,
      eventType: {
        slug: eventType.slug,
        schedulingType: eventType.schedulingType,
        hosts: eventType.hosts,
      },
      bookerUrl: workflow.bookerUrl,
    };

    if (workflow.isNormalBookingOrFirstRecurringSlot) {
      const creditService = new CreditService();

      await WorkflowService.scheduleWorkflowsFilteredByTriggerEvent({
        workflows: workflow.workflows,
        smsReminderNumber: workflow.smsReminderNumber || null,
        calendarEvent: calendarEventForWorkflow,
        hideBranding: !!eventType.owner?.hideBranding,
        seatReferenceUid: evt.attendeeSeatId,
        isDryRun,
        triggers: [WorkflowTriggerEvents.BOOKING_PAYMENT_INITIATED],
        creditCheckFn: creditService.hasAvailableCredits.bind(creditService),
      });
    }
  } catch (error) {
    logger.error(
      "Error while scheduling workflow reminders for booking payment initiated",
      JSON.stringify({ error })
    );
  }
}

/**
 * Starts the payment of a booking that requires one: creates the payment through the payment app, triggers the
 * BOOKING_PAYMENT_INITIATED webhooks and workflows, and returns the created payment.
 */
export async function handleBookingPayment(params: BookingPaymentParams) {
  const { booking, evt, eventType, organizerUser, paymentAppData, isDryRun, webhook } = params;
  params.logger.debug(`Booking ${organizerUser.username} requires payment`);
  const eventTypePaymentAppCredential = await findEventTypePaymentAppCredential({
    prismaClient: params.prismaClient,
    paymentAppData,
    organizerUserId: organizerUser.id,
  });

  // Convert type of eventTypePaymentAppCredential to appId: EventTypeAppList
  if (!booking.user) booking.user = organizerUser;
  const payment = await handlePayment({
    evt,
    selectedEventType: {
      ...eventType,
      metadata: eventType.metadata
        ? {
            ...eventType.metadata,
            apps: eventType.metadata?.apps as Prisma.JsonValue,
          }
        : {},
    },
    paymentAppCredentials: eventTypePaymentAppCredential as IEventTypePaymentCredentialType,
    booking,
    bookerName: params.bookerName,
    bookerEmail: params.bookerEmail,
    bookerPhoneNumber: params.bookerPhoneNumber,
    isDryRun,
    bookingFields: eventType.bookingFields,
    locale: params.language,
  });
  const subscriberOptionsPaymentInitiated: GetSubscriberOptions = {
    userId: webhook.triggerForUser ? organizerUser.id : null,
    eventTypeId: webhook.eventTypeId,
    triggerEvent: WebhookTriggerEvents.BOOKING_PAYMENT_INITIATED,
    teamId: webhook.teamId,
    orgId: webhook.orgId,
    oAuthClientId: webhook.platformClientId,
  };
  await handleWebhookTrigger({
    subscriberOptions: subscriberOptionsPaymentInitiated,
    eventTrigger: WebhookTriggerEvents.BOOKING_PAYMENT_INITIATED,
    webhookData: {
      ...webhook.webhookData,
      paymentId: payment?.id,
    },
    isDryRun,
    traceContext: webhook.traceContext,
  });

  await schedulePaymentInitiatedWorkflows(params);

  return payment;
}
