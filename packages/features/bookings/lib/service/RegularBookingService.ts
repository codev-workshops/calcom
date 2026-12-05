import processExternalId from "@calcom/app-store/_utils/calendars/processExternalId";
import { getPaymentAppData } from "@calcom/app-store/_utils/payments/getPaymentAppData";
import { metadata as GoogleMeetMetadata } from "@calcom/app-store/googlevideo/_metadata";
import { getLocationValueForDB, MeetLocationType } from "@calcom/app-store/locations";
import {
  eventTypeAppMetadataOptionalSchema,
  eventTypeMetaDataSchemaWithTypedApps,
} from "@calcom/app-store/zod-utils";
import dayjs from "@calcom/dayjs";
import { scheduleMandatoryReminder } from "@calcom/ee/workflows/lib/reminders/scheduleMandatoryReminder";
import getICalUID from "@calcom/emails/lib/getICalUID";
import { makeGuestActor } from "@calcom/features/booking-audit/lib/makeActor";
import type {
  BookingDataSchemaGetter,
  BookingHandlerInput,
  CreateBookingMeta,
  CreateRegularBookingData,
} from "@calcom/features/bookings/lib/dto/types";
import EventManager, { placeholderCreatedEvent } from "@calcom/features/bookings/lib/EventManager";
import type { CheckBookingAndDurationLimitsService } from "@calcom/features/bookings/lib/handleNewBooking/checkBookingAndDurationLimits";
import { handlePayment } from "@calcom/features/bookings/lib/handlePayment";
import { handleWebhookTrigger } from "@calcom/features/bookings/lib/handleWebhookTrigger";
import { isEventTypeLoggingEnabled } from "@calcom/features/bookings/lib/isEventTypeLoggingEnabled";
import type { BookingEventHandlerService } from "@calcom/features/bookings/lib/onBookingEvents/BookingEventHandlerService";
import type { BookingRescheduledPayload } from "@calcom/features/bookings/lib/onBookingEvents/types.d";
import type { BookingEmailAndSmsTasker } from "@calcom/features/bookings/lib/tasker/BookingEmailAndSmsTasker";
import { CalendarEventBuilder } from "@calcom/features/CalendarEventBuilder";
import { getSpamCheckService } from "@calcom/features/di/watchlist/containers/SpamCheckService.container";
import { CreditService } from "@calcom/features/ee/billing/credit-service";
import { getBookerBaseUrl } from "@calcom/features/ee/organizations/lib/getBookerUrlServer";
import AssignmentReasonRecorder from "@calcom/features/ee/round-robin/assignmentReason/AssignmentReasonRecorder";
import { getAllWorkflowsFromEventType } from "@calcom/features/ee/workflows/lib/getAllWorkflowsFromEventType";
import { WorkflowService } from "@calcom/features/ee/workflows/lib/service/WorkflowService";
import { WorkflowRepository } from "@calcom/features/ee/workflows/repositories/WorkflowRepository";
import { getEventName, updateHostInEventName } from "@calcom/features/eventtypes/lib/eventNaming";
import type { FeaturesRepository } from "@calcom/features/flags/features.repository";
import { getFullName } from "@calcom/features/form-builder/utils";
import type { HashedLinkService } from "@calcom/features/hashedLink/lib/service/HashedLinkService";
import { ProfileRepository } from "@calcom/features/profile/repositories/ProfileRepository";
import { handleAnalyticsEvents } from "@calcom/features/tasker/tasks/analytics/handleAnalyticsEvents";
import type { UserRepository } from "@calcom/features/users/repositories/UserRepository";
import { UsersRepository } from "@calcom/features/users/users.repository";
import type { GetSubscriberOptions } from "@calcom/features/webhooks/lib/getWebhooks";
import getWebhooks from "@calcom/features/webhooks/lib/getWebhooks";
import {
  cancelNoShowTasksForBooking,
  deleteWebhookScheduledTriggers,
  scheduleTrigger,
} from "@calcom/features/webhooks/lib/scheduleTrigger";
import type { EventPayloadType, EventTypeInfo } from "@calcom/features/webhooks/lib/sendPayload";
import { getVideoCallUrlFromCalEvent } from "@calcom/lib/CalEventParser";
import { ENABLE_ASYNC_TASKER } from "@calcom/lib/constants";
import { ErrorCode } from "@calcom/lib/errorCodes";
import getOrgIdFromMemberOrTeamId from "@calcom/lib/getOrgIdFromMemberOrTeamId";
import { getTeamIdFromEventType } from "@calcom/lib/getTeamIdFromEventType";
import { HttpError } from "@calcom/lib/http-error";
import { criticalLogger } from "@calcom/lib/logger.server";
import { getPiiFreeCalendarEvent, getPiiFreeEventType } from "@calcom/lib/piiFreeData";
import { safeStringify } from "@calcom/lib/safeStringify";
import { getServerErrorFromUnknown } from "@calcom/lib/server/getServerErrorFromUnknown";
import { getTranslation } from "@calcom/lib/server/i18n";
import { getTimeFormatStringFromUserTimeFormat } from "@calcom/lib/timeFormat";
import { distributedTracing } from "@calcom/lib/tracing/factory";
import type { PrismaClient } from "@calcom/prisma";
import type { AssignmentReasonEnum, DestinationCalendar, Prisma, User } from "@calcom/prisma/client";
import {
  BookingStatus,
  CreationSource,
  SchedulingType,
  WebhookTriggerEvents,
  WorkflowTriggerEvents,
} from "@calcom/prisma/enums";
import type {
  AdditionalInformation,
  AppsStatus,
  CalEventResponses,
  CalendarEvent,
} from "@calcom/types/Calendar";
import type { EventResult, PartialReference } from "@calcom/types/EventManager";
import short, { uuid } from "short-uuid";
import { v5 as uuidv5 } from "uuid";
import type { BookingRepository } from "../../repositories/BookingRepository";
import { BookingActionMap, type BookingActionType, BookingEmailSmsHandler } from "../BookingEmailSmsHandler";
import { getAllCredentialsIncludeServiceAccountKey } from "../getAllCredentialsForUsersOnEvent/getAllCredentials";
import { refreshCredentials } from "../getAllCredentialsForUsersOnEvent/refreshCredentials";
import getBookingDataSchema from "../getBookingDataSchema";
import type { LuckyUserService } from "../getLuckyUser";
import { addVideoCallDataToEvent } from "../handleNewBooking/addVideoCallDataToEvent";
import type { Booking, createBooking } from "../handleNewBooking/createBooking";
import { getBookingData } from "../handleNewBooking/getBookingData";
import { getCustomInputsResponses } from "../handleNewBooking/getCustomInputsResponses";
import { getEventType } from "../handleNewBooking/getEventType";
import { getLocationValuesForDb } from "../handleNewBooking/getLocationValuesForDb";
import { getRequiresConfirmationFlags } from "../handleNewBooking/getRequiresConfirmationFlags";
import { getVideoCallDetails } from "../handleNewBooking/getVideoCallDetails";
import { handleAppsStatus } from "../handleNewBooking/handleAppsStatus";
import { loadAndValidateUsers } from "../handleNewBooking/loadAndValidateUsers";
import type { BookingType } from "../handleNewBooking/originalRescheduledBookingUtils";
import { scheduleNoShowTriggers } from "../handleNewBooking/scheduleNoShowTriggers";
import type { IEventTypePaymentCredentialType } from "../handleNewBooking/types";
import { validateBookingTimeIsNotOutOfBounds } from "../handleNewBooking/validateBookingTimeIsNotOutOfBounds";
import { validateEventLength } from "../handleNewBooking/validateEventLength";
import handleSeats from "../handleSeats/handleSeats";
import type { IBookingService } from "../interfaces/IBookingService";
import { emitBookingAuditEvent } from "./regularBooking/emitBookingAuditEvent";
import { findExistingAttendeeBookingResponse } from "./regularBooking/findExistingAttendeeBooking";
import { handleBookingPayment } from "./regularBooking/handleBookingPayment";
import { resolveOrganizerUser } from "./regularBooking/hostSelectionHelpers";
import {
  type AssignmentReason,
  type CreatedBooking,
  persistBooking,
  rethrowBookingSaveError,
} from "./regularBooking/persistBooking";
import {
  buildBookingAttendees,
  getAttendeeLocaleOnReschedule,
  resolveBookingLocationType,
} from "./regularBooking/resolveBookingParticipants";
import {
  isNormalOrFirstRecurringBooking,
  resolveRescheduleBookingContext,
  validateRescheduleRestrictions,
} from "./regularBooking/resolveRescheduleContext";
import { resolveSeatedBookingState } from "./regularBooking/resolveSeatedBookingHosts";
import { runPostBookingTasks } from "./regularBooking/runPostBookingTasks";
import { selectBookingHosts } from "./regularBooking/selectBookingHosts";
import {
  sendBookingRequestedEmails,
  syncBookingCalendarEvents,
} from "./regularBooking/syncBookingCalendarEvents";
import { buildBookingWebhookData, triggerBookingWebhooks } from "./regularBooking/triggerBookingWebhooks";
import {
  assertBookerEmailNotBlocked,
  checkActiveBookingsLimitForNewBooking,
  verifyBookerEmailCode,
} from "./regularBooking/validateBooker";
import {
  assertValidEventTypeForBooking,
  getEventTimeZone,
  isTeamSchedulingType,
  loadRoutingFormResponse,
  resolveContactOwnerEmail,
  resolveDynamicUserList,
} from "./regularBooking/validateEventType";

const translator = short();

function getICalSequence(originalRescheduledBooking: BookingType | null) {
  // If new booking set the sequence to 0
  if (!originalRescheduledBooking) {
    return 0;
  }

  // If rescheduling and there is no sequence set, assume sequence should be 1
  if (!originalRescheduledBooking.iCalSequence) {
    return 1;
  }

  // If rescheduling then increment sequence by 1
  return originalRescheduledBooking.iCalSequence + 1;
}

type ReturnTypeCreateBooking = Awaited<ReturnType<typeof createBooking>>;
export const buildDryRunBooking = ({
  eventTypeId,
  organizerUser,
  eventName,
  startTime,
  endTime,
  contactOwnerFromReq,
  contactOwnerEmail,
  allHostUsers,
  isManagedEventType,
}: {
  eventTypeId: number;
  organizerUser: {
    id: number;
    name: string | null;
    username: string | null;
    email: string;
    timeZone: string;
  };
  eventName: string;
  startTime: string;
  endTime: string;
  contactOwnerFromReq: string | null;
  contactOwnerEmail: string | null;
  allHostUsers: { id: number }[];
  isManagedEventType: boolean;
}) => {
  const sanitizedOrganizerUser = {
    id: organizerUser.id,
    name: organizerUser.name,
    username: organizerUser.username,
    email: organizerUser.email,
    timeZone: organizerUser.timeZone,
  };
  const booking = {
    id: -101,
    uid: "DRY_RUN_UID",
    iCalUID: "DRY_RUN_ICAL_UID",
    status: BookingStatus.ACCEPTED,
    eventTypeId: eventTypeId,
    user: sanitizedOrganizerUser,
    userId: sanitizedOrganizerUser.id,
    title: eventName,
    startTime: new Date(startTime),
    endTime: new Date(endTime),
    createdAt: new Date(),
    updatedAt: new Date(),
    attendees: [],
    oneTimePassword: null,
    smsReminderNumber: null,
    metadata: {},
    idempotencyKey: null,
    userPrimaryEmail: null,
    description: null,
    customInputs: null,
    responses: null,
    location: null,
    paid: false,
    cancellationReason: null,
    rejectionReason: null,
    dynamicEventSlugRef: null,
    dynamicGroupSlugRef: null,
    fromReschedule: null,
    recurringEventId: null,
    scheduledJobs: [],
    rescheduledBy: null,
    destinationCalendarId: null,
    reassignReason: null,
    reassignById: null,
    rescheduled: false,
    isRecorded: false,
    iCalSequence: 0,
    rating: null,
    ratingFeedback: null,
    noShowHost: null,
    cancelledBy: null,
    creationSource: CreationSource.WEBAPP,
    references: [],
    payment: [],
  } satisfies ReturnTypeCreateBooking;

  /**
   * Troubleshooting data
   */
  const troubleshooterData = {
    organizerUserId: organizerUser.id,
    eventTypeId,
    askedContactOwnerEmail: contactOwnerFromReq,
    usedContactOwnerEmail: contactOwnerEmail,
    allHostUsers: allHostUsers.map((user) => user.id),
    isManagedEventType: isManagedEventType,
  };

  return {
    booking,
    troubleshooterData,
  };
};

export const buildEventForTeamEventType = async ({
  existingEvent: evt,
  users,
  organizerUser,
  schedulingType,
  team,
}: {
  existingEvent: Partial<CalendarEvent>;
  users: (Pick<User, "id" | "name" | "timeZone" | "locale" | "email"> & {
    destinationCalendar: DestinationCalendar | null;
    isFixed?: boolean;
  })[];
  organizerUser: { email: string };
  schedulingType: SchedulingType | null;
  team?: {
    id: number;
    name: string;
  } | null;
}) => {
  // not null assertion.
  if (!schedulingType) {
    throw new Error("Scheduling type is required for team event type");
  }
  const teamDestinationCalendars: DestinationCalendar[] = [];
  const fixedUsers = users.filter((user) => user.isFixed);
  const nonFixedUsers = users.filter((user) => !user.isFixed);
  const filteredUsers =
    schedulingType === SchedulingType.ROUND_ROBIN ? [...fixedUsers, ...nonFixedUsers] : users;

  // Organizer or user owner of this event type it's not listed as a team member.
  const teamMemberPromises = filteredUsers
    .filter((user) => user.email !== organizerUser.email)
    .map(async (user) => {
      // TODO: Add back once EventManager tests are ready https://github.com/calcom/cal.com/pull/14610#discussion_r1567817120
      // push to teamDestinationCalendars if it's a team event but collective only
      if (schedulingType === "COLLECTIVE" && user.destinationCalendar) {
        teamDestinationCalendars.push({
          ...user.destinationCalendar,
          externalId: processExternalId(user.destinationCalendar),
        });
      }

      return {
        id: user.id,
        email: user.email ?? "",
        name: user.name ?? "",
        firstName: "",
        lastName: "",
        timeZone: user.timeZone,
        language: {
          translate: await getTranslation(user.locale ?? "en", "common"),
          locale: user.locale ?? "en",
        },
      };
    });

  const teamMembers = await Promise.all(teamMemberPromises);

  const updatedEvt = CalendarEventBuilder.fromEvent(evt)
    ?.withDestinationCalendar([...(evt.destinationCalendar ?? []), ...teamDestinationCalendars])
    .build();

  if (!updatedEvt) {
    throw new HttpError({
      statusCode: 400,
      message: "Failed to build event with destination calendar due to missing required fields",
    });
  }

  evt = updatedEvt;

  const teamEvt = CalendarEventBuilder.fromEvent(evt)
    ?.withTeam({
      members: teamMembers,
      name: team?.name || "Nameless",
      id: team?.id ?? 0,
    })
    .build();

  if (!teamEvt) {
    throw new HttpError({
      statusCode: 400,
      message: "Failed to build team event due to missing required fields",
    });
  }

  return teamEvt;
};

function buildTroubleshooterData({
  eventType,
}: {
  eventType: {
    id: number;
    slug: string;
  };
}) {
  const troubleshooterData: {
    organizerUser: {
      id: number;
    } | null;
    eventType: {
      id: number;
      slug: string;
    };
    allHostUsers: number[];
    luckyUsers: number[];
    luckyUserPool: number[];
    fixedUsers: number[];
    luckyUsersFromFirstBooking: number[];
    usedContactOwnerEmail: string | null;
    askedContactOwnerEmail: string | null;
    isManagedEventType: boolean;
  } = {
    organizerUser: null,
    eventType: {
      id: eventType.id,
      slug: eventType.slug,
    },
    luckyUsers: [],
    luckyUserPool: [],
    fixedUsers: [],
    luckyUsersFromFirstBooking: [],
    usedContactOwnerEmail: null,
    allHostUsers: [],
    askedContactOwnerEmail: null,
    isManagedEventType: false,
  };
  return troubleshooterData;
}

export interface IBookingServiceDependencies {
  checkBookingAndDurationLimitsService: CheckBookingAndDurationLimitsService;
  prismaClient: PrismaClient;
  bookingRepository: BookingRepository;
  luckyUserService: LuckyUserService;
  userRepository: UserRepository;
  hashedLinkService: HashedLinkService;
  bookingEmailAndSmsTasker: BookingEmailAndSmsTasker;
  featuresRepository: FeaturesRepository;
  bookingEventHandler: BookingEventHandlerService;
}

/**
 * TODO: Ideally we should send organizationId directly to handleNewBooking.
 * webapp can derive from domain and API V2 knows it already through its endpoint URL
 */
async function getEventOrganizationId({
  eventType,
}: {
  eventType: {
    userId: number | null;
    team: {
      parentId: number | null;
    } | null;
    parent: {
      team: {
        parentId: number | null;
      } | null;
    } | null;
  };
}) {
  let eventOrganizationId: number | null = null;
  const team = eventType.team ?? eventType.parent?.team ?? null;
  eventOrganizationId = team?.parentId ?? null;

  if (eventOrganizationId) {
    return eventOrganizationId;
  }

  if (eventType.userId) {
    // TODO: Moving it to instance based access through DI in a followup
    const profile = await ProfileRepository.findFirstForUserId({
      userId: eventType.userId,
    });
    eventOrganizationId = profile?.organizationId ?? null;
    return eventOrganizationId;
  }

  return eventOrganizationId;
}

async function handler(
  input: BookingHandlerInput,
  deps: IBookingServiceDependencies,
  bookingDataSchemaGetter: BookingDataSchemaGetter = getBookingDataSchema
) {
  const {
    bookingData: rawBookingData,
    userId,
    platformClientId,
    platformCancelUrl,
    platformBookingUrl,
    platformRescheduleUrl,
    platformBookingLocation,
    hostname,
    forcedSlug,
    areCalendarEventsEnabled = true,
    skipAvailabilityCheck = false,
    skipEventLimitsCheck = false,
    skipCalendarSyncTaskCreation = false,
    traceContext: passedTraceContext,
  } = input;
  let bookingEmailsAndSmsTaskerAction: BookingActionType = BookingActionMap.requested;

  const traceContext = passedTraceContext ?? distributedTracing.createTrace("booking_creation");

  const tracingLogger = distributedTracing.getTracingLogger(traceContext, {
    eventTypeId: rawBookingData.eventTypeId,
    userId: userId,
    eventTypeSlug: rawBookingData.eventTypeSlug,
  });

  const isPlatformBooking = !!platformClientId;

  const eventType = await getEventType({
    eventTypeId: rawBookingData.eventTypeId,
    eventTypeSlug: rawBookingData.eventTypeSlug,
  });

  // Early validation: Check reschedule restrictions if rescheduling
  await validateRescheduleRestrictions({
    rescheduleUid: rawBookingData.rescheduleUid,
    userId: userId ?? null,
    eventType,
  });

  const bookingDataSchema = bookingDataSchemaGetter({
    view: rawBookingData.rescheduleUid ? "reschedule" : "booking",
    bookingFields: eventType.bookingFields,
  });

  const bookingData = await getBookingData({
    reqBody: rawBookingData,
    eventType,
    schema: bookingDataSchema,
  });

  const {
    recurringCount,
    noEmail,
    eventTypeId,
    eventTypeSlug,
    hasHashedBookingLink,
    language,
    appsStatus: reqAppsStatus,
    name: bookerName,
    attendeePhoneNumber: bookerPhoneNumber,
    email: bookerEmail,
    guests: reqGuests,
    location,
    notes: additionalNotes,
    smsReminderNumber,
    rescheduleReason,
    luckyUsers,
    routedTeamMemberIds,
    reroutingFormResponses,
    routingFormResponseId,
    rrHostSubsetIds,
    _isDryRun: isDryRun = false,
    ...reqBody
  } = bookingData;

  let troubleshooterData = buildTroubleshooterData({
    eventType,
  });

  const emailsAndSmsHandler = new BookingEmailSmsHandler({ logger: tracingLogger });

  await assertBookerEmailNotBlocked({
    loggedInUserId: userId,
    bookerEmail,
    verificationCode: reqBody.verificationCode,
    isReschedule: !!rawBookingData.rescheduleUid,
  });

  const spamCheckService = getSpamCheckService();
  const eventOrganizationId = await getEventOrganizationId({
    eventType,
  });

  spamCheckService.startCheck({ email: bookerEmail, organizationId: eventOrganizationId });

  await checkActiveBookingsLimitForNewBooking({
    rescheduleUid: rawBookingData.rescheduleUid,
    eventTypeId,
    maxActiveBookingsPerBooker: eventType.maxActiveBookingsPerBooker,
    bookerEmail,
    bookingStart: reqBody.start,
    offerToRescheduleLastBooking: eventType.maxActiveBookingPerBookerOfferReschedule,
  });

  await verifyBookerEmailCode({
    requiresBookerEmailVerification: eventType.requiresBookerEmailVerification,
    rescheduleUid: rawBookingData.rescheduleUid,
    verificationCode: reqBody.verificationCode,
    bookerEmail,
  });

  if (isEventTypeLoggingEnabled({ eventTypeId, usernameOrTeamName: reqBody.user })) {
    tracingLogger.settings.minLevel = 0;
  }

  const fullName = getFullName(bookerName);
  // Why are we only using "en" locale
  const tGuests = await getTranslation("en", "common");

  const dynamicUserList = resolveDynamicUserList(reqBody.user);
  assertValidEventTypeForBooking(eventType);

  const {
    bookingSeat,
    rescheduleUid,
    originalRescheduledBooking: initialRescheduledBooking,
  } = await resolveRescheduleBookingContext({
    rescheduleUid: reqBody.rescheduleUid,
    hasSeatsPerTimeSlot: !!eventType.seatsPerTimeSlot,
  });
  let originalRescheduledBooking = initialRescheduledBooking;
  const isNormalBookingOrFirstRecurringSlot = isNormalOrFirstRecurringBooking(
    input.bookingData.allRecurringDates,
    input.bookingData.isFirstRecurringSlot
  );

  const paymentAppData = getPaymentAppData({
    ...eventType,
    metadata: eventTypeMetaDataSchemaWithTypedApps.parse(eventType.metadata),
  });

  const { userReschedulingIsOwner, isConfirmedByDefault } = await getRequiresConfirmationFlags({
    eventType,
    bookingStartTime: reqBody.start,
    userId,
    originalRescheduledBookingOrganizerId: originalRescheduledBooking?.user?.id,
    paymentAppData,
    bookerEmail,
  });

  // For unconfirmed bookings or round robin bookings with the same attendee and timeslot, return the original booking
  const existingAttendeeBookingResponse = await findExistingAttendeeBookingResponse({
    bookingRepository: deps.bookingRepository,
    eventTypeId,
    schedulingType: eventType.schedulingType,
    isConfirmedByDefault,
    userReschedulingIsOwner,
    paymentPrice: paymentAppData.price,
    bookerEmail,
    bookerPhoneNumber,
    bookingStart: reqBody.start,
    isDryRun,
    troubleshooterData,
  });

  if (existingAttendeeBookingResponse) {
    return existingAttendeeBookingResponse;
  }

  const isTeamEventType = isTeamSchedulingType(eventType.schedulingType);

  tracingLogger.info(
    `Booking eventType ${eventTypeId} started`,
    safeStringify({
      reqBody: {
        user: reqBody.user,
        eventTypeId,
        eventTypeSlug,
        startTime: reqBody.start,
        endTime: reqBody.end,
        rescheduleUid: reqBody.rescheduleUid,
        location: location,
        timeZone: reqBody.timeZone,
      },
      isTeamEventType,
      eventType: getPiiFreeEventType(eventType),
      dynamicUserList,
      paymentAppData: {
        enabled: paymentAppData.enabled,
        price: paymentAppData.price,
        paymentOption: paymentAppData.paymentOption,
        currency: paymentAppData.currency,
        appId: paymentAppData.appId,
      },
    })
  );

  const eventTimeZone = getEventTimeZone(eventType);

  await validateBookingTimeIsNotOutOfBounds<typeof eventType>(
    reqBody.start,
    reqBody.timeZone,
    eventType,
    eventTimeZone,
    tracingLogger
  );

  validateEventLength({
    reqBodyStart: reqBody.start,
    reqBodyEnd: reqBody.end,
    eventTypeMultipleDuration: eventType.metadata?.multipleDuration,
    eventTypeLength: eventType.length,
    logger: tracingLogger,
  });

  const { contactOwnerFromReq, contactOwnerEmail } = resolveContactOwnerEmail({
    teamMemberEmail: reqBody.teamMemberEmail,
    skipContactOwner: reqBody.skipContactOwner,
    rescheduleUid: reqBody.rescheduleUid,
    routedTeamMemberIds,
  });
  const crmRecordId: string | undefined = reqBody.crmRecordId ?? undefined;

  const routingFormResponse = await loadRoutingFormResponse({
    routedTeamMemberIds,
    routingFormResponseId,
    prismaClient: deps.prismaClient,
  });

  const { qualifiedRRUsers, additionalFallbackRRUsers, fixedUsers } = await loadAndValidateUsers({
    hostname,
    forcedSlug,
    isPlatform: isPlatformBooking,
    eventType,
    eventTypeId,
    dynamicUserList,
    logger: tracingLogger,
    routedTeamMemberIds: routedTeamMemberIds ?? null,
    contactOwnerEmail,
    rescheduleUid: reqBody.rescheduleUid || null,
    routingFormResponse,
    rrHostSubsetIds: rrHostSubsetIds ?? undefined,
  });

  // We filter out users but ensure allHostUsers remain same.
  let users = [...qualifiedRRUsers, ...additionalFallbackRRUsers, ...fixedUsers];

  const firstUser = users[0];

  let { locationBodyString, organizerOrFirstDynamicGroupMemberDefaultLocationUrl } = getLocationValuesForDb({
    dynamicUserList,
    users,
    location,
  });

  if (!skipEventLimitsCheck) {
    await deps.checkBookingAndDurationLimitsService.checkBookingAndDurationLimits({
      eventType,
      reqBodyStart: reqBody.start,
      reqBodyRescheduleUid: reqBody.rescheduleUid,
    });
  }

  const seatedBookingState = await resolveSeatedBookingState({
    seatsPerTimeSlot: eventType.seatsPerTimeSlot,
    eventTypeId: eventType.id,
    schedulingType: eventType.schedulingType,
    bookingStart: reqBody.start,
    users,
    prismaClient: deps.prismaClient,
  });

  const hostSelection = await selectBookingHosts({
    eventType,
    users: seatedBookingState.users,
    qualifiedRRUsers,
    additionalFallbackRRUsers,
    fixedUsers,
    isFirstSeat: seatedBookingState.isFirstSeat,
    recurringCount,
    recurringBookingData: input.bookingData,
    luckyUserIdsFromFirstBooking: luckyUsers,
    startTime: reqBody.start,
    endTime: reqBody.end,
    timeZone: reqBody.timeZone,
    originalRescheduledBooking,
    skipAvailabilityCheck,
    routingFormResponse,
    luckyUserService: deps.luckyUserService,
    logger: tracingLogger,
  });
  users = hostSelection.users;
  const { availableUsers, luckyUserResponse } = hostSelection;
  troubleshooterData = { ...troubleshooterData, ...hostSelection.troubleshooterData };

  // If the team member is requested then they should be the organizer
  const organizerUser = resolveOrganizerUser(users, reqBody.teamMemberEmail);

  const tOrganizer = await getTranslation(organizerUser?.locale ?? "en", "common");
  const allCredentials = await getAllCredentialsIncludeServiceAccountKey(organizerUser, eventType);

  const { attendeeLanguage, attendeeTimezone } = getAttendeeLocaleOnReschedule({
    userReschedulingIsOwner,
    originalRescheduledBookingAttendees: originalRescheduledBooking?.attendees,
    bookerEmail,
    language,
    timeZone: reqBody.timeZone,
  });

  const tAttendees = await getTranslation(attendeeLanguage ?? "en", "common");

  const isManagedEventType = !!eventType.parentId;

  ({ locationBodyString, organizerOrFirstDynamicGroupMemberDefaultLocationUrl } = resolveBookingLocationType({
    locationBodyString,
    organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
    eventTypeLocations: eventType.locations,
    firstUserCredentials: firstUser.credentials,
    organizerMetadata: organizerUser.metadata,
    useOrganizerAppLink: isManagedEventType || isTeamEventType,
  }));

  const { invitee, guests } = await buildBookingAttendees({
    booker: { email: bookerEmail, fullName, phoneNumber: bookerPhoneNumber, name: bookerName },
    attendeeTimezone,
    attendeeLanguage,
    tAttendees,
    tGuests,
    reqGuests,
    isTeamEventType,
    hostEmails: users.map((user) => user.email),
    userRepository: deps.userRepository,
    logger: tracingLogger,
  });

  const seed = `${organizerUser.username}:${dayjs(reqBody.start).utc().format()}:${new Date().getTime()}`;
  const uid = translator.fromUUID(uuidv5(seed, uuidv5.URL));

  // For static link based video apps, it would have the static URL value instead of it's type(e.g. integrations:campfire_video)
  // This ensures that createMeeting isn't called for static video apps as bookingLocation becomes just a regular value for them.
  const { bookingLocation, conferenceCredentialId } = organizerOrFirstDynamicGroupMemberDefaultLocationUrl
    ? {
        bookingLocation: organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
        conferenceCredentialId: undefined,
      }
    : getLocationValueForDB(locationBodyString, eventType.locations);

  tracingLogger.info("locationBodyString", locationBodyString);
  tracingLogger.info("event type locations", eventType.locations);

  const customInputs = getCustomInputsResponses(reqBody, eventType.customInputs);
  const attendeesList = [...invitee, ...guests];

  const responses = reqBody.responses || null;
  const evtName = !eventType?.isDynamic ? eventType.eventName : responses?.title;
  const eventNameObject = {
    //TODO: Can we have an unnamed attendee? If not, I would really like to throw an error here.
    attendeeName: fullName || "Nameless",
    eventType: eventType.title,
    eventName: evtName,
    // we send on behalf of team if >1 round robin attendee | collective
    teamName: eventType.schedulingType === "COLLECTIVE" || users.length > 1 ? eventType.team?.name : null,
    // TODO: Can we have an unnamed organizer? If not, I would really like to throw an error here.
    host: organizerUser.name || "Nameless",
    location: bookingLocation,
    eventDuration: dayjs(reqBody.end).diff(reqBody.start, "minutes"),
    bookingFields: { ...responses },
    t: tOrganizer,
  };

  const iCalUID = getICalUID({
    event: { iCalUID: originalRescheduledBooking?.iCalUID, uid: originalRescheduledBooking?.uid },
    uid,
  });
  // For bookings made before introducing iCalSequence, assume that the sequence should start at 1. For new bookings start at 0.
  const iCalSequence = getICalSequence(originalRescheduledBooking);
  const organizerOrganizationProfile = await deps.prismaClient.profile.findFirst({
    where: {
      userId: organizerUser.id,
    },
  });

  const organizerOrganizationId = organizerOrganizationProfile?.organizationId;
  const bookerUrl = eventType.team
    ? await getBookerBaseUrl(eventType.team.parentId)
    : await getBookerBaseUrl(organizerOrganizationId ?? null);

  const destinationCalendar = eventType.destinationCalendar
    ? [eventType.destinationCalendar]
    : organizerUser.destinationCalendar
      ? [organizerUser.destinationCalendar]
      : null;

  let organizerEmail = organizerUser.email || "Email-less";
  if (eventType.useEventTypeDestinationCalendarEmail && destinationCalendar?.[0]?.primaryEmail) {
    organizerEmail = destinationCalendar[0].primaryEmail;
  } else if (eventType.secondaryEmailId && eventType.secondaryEmail?.email) {
    organizerEmail = eventType.secondaryEmail.email;
  }

  //update cal event responses with latest location value , later used by webhook
  if (reqBody.calEventResponses)
    reqBody.calEventResponses["location"].value = {
      value: platformBookingLocation ?? bookingLocation,
      optionValue: "",
    };

  const eventName = getEventName(eventNameObject);

  const builtEvt = new CalendarEventBuilder()
    .withBasicDetails({
      bookerUrl,
      title: eventName,
      startTime: dayjs(reqBody.start).utc().format(),
      endTime: dayjs(reqBody.end).utc().format(),
      additionalNotes,
    })
    .withEventType({
      slug: eventType.slug,
      description: eventType.description,
      id: eventType.id,
      hideCalendarNotes: eventType.hideCalendarNotes,
      hideCalendarEventDetails: eventType.hideCalendarEventDetails,
      hideOrganizerEmail: eventType.hideOrganizerEmail,
      schedulingType: eventType.schedulingType,
      seatsPerTimeSlot: eventType.seatsPerTimeSlot,
      // if seats are not enabled we should default true
      seatsShowAttendees: eventType.seatsPerTimeSlot ? eventType.seatsShowAttendees : true,
      seatsShowAvailabilityCount: eventType.seatsPerTimeSlot ? eventType.seatsShowAvailabilityCount : true,
      customReplyToEmail: eventType.customReplyToEmail,
      disableRescheduling: eventType.disableRescheduling ?? false,
      disableCancelling: eventType.disableCancelling ?? false,
    })
    .withOrganizer({
      id: organizerUser.id,
      name: organizerUser.name || "Nameless",
      email: organizerEmail,
      username: organizerUser.username || undefined,
      usernameInOrg: organizerOrganizationProfile?.username || undefined,
      timeZone: organizerUser.timeZone,
      language: { translate: tOrganizer, locale: organizerUser.locale ?? "en" },
      timeFormat: getTimeFormatStringFromUserTimeFormat(organizerUser.timeFormat),
    })
    .withAttendees(attendeesList)
    .withMetadataAndResponses({
      additionalNotes,
      customInputs,
      responses: reqBody.calEventResponses || null,
      userFieldsResponses: reqBody.calEventUserFieldsResponses || null,
    })
    .withLocation({
      location: platformBookingLocation ?? bookingLocation, // Will be processed by the EventManager later.
      conferenceCredentialId,
    })
    .withDestinationCalendar(destinationCalendar)
    .withIdentifiers({ iCalUID, iCalSequence })
    .withConfirmation({
      requiresConfirmation: !isConfirmedByDefault,
      isConfirmedByDefault,
    })
    .withPlatformVariables({
      platformClientId,
      platformRescheduleUrl,
      platformCancelUrl,
      platformBookingUrl,
    })
    .withOrganization(organizerOrganizationId)
    .withHashedLink(hasHashedBookingLink ? (reqBody.hashedLink ?? null) : null)
    .build();

  if (!builtEvt) {
    throw new HttpError({
      statusCode: 400,
      message: "Failed to build calendar event due to missing required fields",
    });
  }

  let evt: CalendarEvent = builtEvt;

  if (input.bookingData.thirdPartyRecurringEventId) {
    const updatedEvt = CalendarEventBuilder.fromEvent(evt)
      ?.withRecurringEventId(input.bookingData.thirdPartyRecurringEventId)
      .build();

    if (!updatedEvt) {
      throw new HttpError({
        statusCode: 400,
        message: "Failed to build event with recurring event ID due to missing required fields",
      });
    }

    evt = updatedEvt;
  }

  if (isTeamEventType) {
    const teamEvt = await buildEventForTeamEventType({
      existingEvent: evt,
      schedulingType: eventType.schedulingType,
      users,
      team: eventType.team,
      organizerUser,
    });

    if (!teamEvt) {
      throw new HttpError({ statusCode: 400, message: "Failed to build team event" });
    }

    evt = teamEvt;
  }

  // data needed for triggering webhooks
  const eventTypeInfo: EventTypeInfo = {
    eventTitle: eventType.title,
    eventDescription: eventType.description,
    price: paymentAppData.price,
    currency: eventType.currency,
    length: dayjs(reqBody.end).diff(dayjs(reqBody.start), "minutes"),
  };

  const teamId = await getTeamIdFromEventType({ eventType });

  const triggerForUser = !teamId || (teamId && eventType.parentId);

  const organizerUserId = triggerForUser ? organizerUser.id : null;

  const orgId = await getOrgIdFromMemberOrTeamId({ memberId: organizerUserId, teamId });

  const subscriberOptions: GetSubscriberOptions = {
    userId: organizerUserId,
    eventTypeId,
    triggerEvent: WebhookTriggerEvents.BOOKING_CREATED,
    teamId,
    orgId,
    oAuthClientId: platformClientId,
  };

  const eventTrigger: WebhookTriggerEvents = rescheduleUid
    ? WebhookTriggerEvents.BOOKING_RESCHEDULED
    : WebhookTriggerEvents.BOOKING_CREATED;

  subscriberOptions.triggerEvent = eventTrigger;

  const subscriberOptionsMeetingEnded = {
    userId: triggerForUser ? organizerUser.id : null,
    eventTypeId,
    triggerEvent: WebhookTriggerEvents.MEETING_ENDED,
    teamId,
    orgId,
    oAuthClientId: platformClientId,
  };

  const subscriberOptionsMeetingStarted = {
    userId: triggerForUser ? organizerUser.id : null,
    eventTypeId,
    triggerEvent: WebhookTriggerEvents.MEETING_STARTED,
    teamId,
    orgId,
    oAuthClientId: platformClientId,
  };

  const workflows = await getAllWorkflowsFromEventType(
    {
      ...eventType,
      metadata: eventTypeMetaDataSchemaWithTypedApps.parse(eventType.metadata),
    },
    organizerUser.id
  );

  const spamCheckResult = await spamCheckService.waitForCheck();

  if (spamCheckResult.isBlocked) {
    const DECOY_ORGANIZER_NAMES = ["Alex Smith", "Jordan Taylor", "Sam Johnson", "Chris Morgan"];
    const randomOrganizerName =
      DECOY_ORGANIZER_NAMES[Math.floor(Math.random() * DECOY_ORGANIZER_NAMES.length)];

    const eventName = getEventName({
      ...eventNameObject,
      host: randomOrganizerName,
    });

    return {
      id: 0,
      uid,
      iCalUID: "",
      status: BookingStatus.ACCEPTED,
      eventTypeId: eventType.id,
      user: {
        name: randomOrganizerName,
        timeZone: "UTC",
        email: null,
      },
      userId: null,
      title: eventName,
      startTime: new Date(reqBody.start),
      endTime: new Date(reqBody.end),
      createdAt: new Date(),
      updatedAt: new Date(),
      attendees: [
        {
          id: 0,
          email: bookerEmail,
          name: fullName,
          timeZone: reqBody.timeZone,
          locale: null,
          phoneNumber: null,
          bookingId: null,
          noShow: null,
        },
      ],
      oneTimePassword: null,
      smsReminderNumber: null,
      metadata: {},
      idempotencyKey: null,
      userPrimaryEmail: null,
      description: eventType.description || null,
      customInputs: null,
      responses: null,
      location: bookingLocation,
      paid: false,
      cancellationReason: null,
      rejectionReason: null,
      dynamicEventSlugRef: null,
      dynamicGroupSlugRef: null,
      fromReschedule: null,
      recurringEventId: null,
      scheduledJobs: [],
      rescheduledBy: null,
      destinationCalendarId: null,
      reassignReason: null,
      reassignById: null,
      rescheduled: false,
      isRecorded: false,
      iCalSequence: 0,
      rating: null,
      ratingFeedback: null,
      noShowHost: null,
      cancelledBy: null,
      creationSource: CreationSource.WEBAPP,
      references: [],
      payment: [],
      isDryRun: false,
      paymentRequired: false,
      paymentUid: undefined,
      luckyUsers: [],
      paymentId: undefined,
      seatReferenceUid: undefined,
      isShortCircuitedBooking: true, // Renamed from isSpamDecoy to avoid exposing spam detection to blocked users
    };
  }

  // For seats, if the booking already exists then we want to add the new attendee to the existing booking
  if (eventType.seatsPerTimeSlot) {
    const newBooking = await handleSeats({
      rescheduleUid,
      reqBookingUid: reqBody.bookingUid,
      eventType,
      evt: { ...evt, seatsPerTimeSlot: eventType.seatsPerTimeSlot, bookerUrl },
      invitee,
      allCredentials,
      organizerUser,
      originalRescheduledBooking,
      bookerEmail,
      bookerPhoneNumber,
      tAttendees,
      bookingSeat,
      reqUserId: input.userId,
      rescheduleReason,
      reqBodyUser: reqBody.user,
      noEmail,
      isConfirmedByDefault,
      additionalNotes,
      reqAppsStatus,
      attendeeLanguage,
      paymentAppData,
      fullName,
      smsReminderNumber,
      eventTypeInfo,
      uid,
      eventTypeId,
      reqBodyMetadata: reqBody.metadata,
      subscriberOptions,
      eventTrigger,
      responses,
      workflows,
      rescheduledBy: reqBody.rescheduledBy,
      isDryRun,
      traceContext,
    });

    if (newBooking) {
      const bookingResponse = {
        ...newBooking,
        user: {
          ...newBooking.user,
          email: null,
        },
        paymentRequired: false,
        isDryRun: isDryRun,
        ...(isDryRun ? { troubleshooterData } : {}),
      };
      return {
        ...bookingResponse,
        ...luckyUserResponse,
      };
    } else {
      // Rescheduling logic for the original seated event was handled in handleSeats
      // We want to use new booking logic for the new time slot
      originalRescheduledBooking = null;
      const updatedEvt = CalendarEventBuilder.fromEvent(evt)
        ?.withIdentifiers({
          iCalUID: getICalUID({
            attendeeId: bookingSeat?.attendeeId,
          }),
        })
        .build();

      if (!updatedEvt) {
        throw new HttpError({
          statusCode: 400,
          message: "Failed to build event with new identifiers due to missing required fields",
        });
      }

      evt = updatedEvt;
    }
  }

  if (reqBody.recurringEventId && eventType.recurringEvent) {
    // Overriding the recurring event configuration count to be the actual number of events booked for
    // the recurring event (equal or less than recurring event configuration count)
    eventType.recurringEvent = Object.assign({}, eventType.recurringEvent, { count: recurringCount });
    evt.recurringEvent = eventType.recurringEvent;
  }

  const changedOrganizer =
    !!originalRescheduledBooking &&
    (eventType.schedulingType === SchedulingType.ROUND_ROBIN ||
      eventType.schedulingType === SchedulingType.COLLECTIVE) &&
    originalRescheduledBooking.userId !== evt.organizer.id;

  const skipDeleteEventsAndMeetings = changedOrganizer;

  const isBookingRequestedReschedule =
    !!originalRescheduledBooking &&
    !!originalRescheduledBooking.rescheduled &&
    originalRescheduledBooking.status === BookingStatus.CANCELLED;

  if (
    changedOrganizer &&
    originalRescheduledBooking &&
    originalRescheduledBooking?.user?.name &&
    organizerUser?.name
  ) {
    evt.title = updateHostInEventName(
      originalRescheduledBooking.title,
      originalRescheduledBooking.user.name,
      organizerUser.name
    );
  }

  let booking: CreatedBooking | null = null;

  tracingLogger.debug(
    "Going to create booking in DB now",
    safeStringify({
      organizerUser: organizerUser.id,
      attendeesList: attendeesList.map((guest) => ({ timeZone: guest.timeZone })),
      requiresConfirmation: evt.requiresConfirmation,
      isConfirmedByDefault,
      userReschedulingIsOwner,
    })
  );

  let assignmentReason: AssignmentReason | undefined;

  if (!isDryRun) {
    ({ booking, evt, assignmentReason } = await persistBooking({
      createBookingParams: {
        uid,
        rescheduledBy: reqBody.rescheduledBy,
        routingFormResponseId: routingFormResponseId,
        reroutingFormResponses: reroutingFormResponses ?? null,
        reqBody: {
          user: reqBody.user,
          metadata: reqBody.metadata,
          recurringEventId: reqBody.recurringEventId,
        },
        eventType: {
          eventTypeData: eventType,
          id: eventTypeId,
          slug: eventTypeSlug,
          organizerUser,
          isConfirmedByDefault,
          paymentAppData,
        },
        input: {
          bookerEmail,
          rescheduleReason,
          smsReminderNumber,
          responses,
        },
        evt,
        originalRescheduledBooking,
        creationSource: input.bookingData.creationSource,
        tracking: reqBody.tracking,
      },
      prismaClient: deps.prismaClient,
      availableUsers,
      organizerSelectedCalendars: organizerUser.allSelectedCalendars,
      assignmentReason: {
        schedulingType: eventType.schedulingType,
        crmOwnerRecordType: reqBody.crmOwnerRecordType,
        crmAppSlug: reqBody.crmAppSlug,
        contactOwnerEmail,
        routingFormResponseId,
        crmRecordId,
        teamId,
        organizerUserId: organizerUser.id,
        isRerouting: !!reroutingFormResponses,
        rescheduledBy: reqBody.rescheduledBy,
      },
      seat: eventType.seatsPerTimeSlot
        ? { bookerResponses: bookingData.responses, additionalNotes, responses, metadata: reqBody.metadata }
        : null,
      eventTypeId,
      logger: tracingLogger,
    }));
  } else {
    try {
      const { booking: dryRunBooking, troubleshooterData: _troubleshooterData } = buildDryRunBooking({
        eventTypeId,
        organizerUser,
        eventName,
        startTime: reqBody.start,
        endTime: reqBody.end,
        contactOwnerFromReq,
        contactOwnerEmail,
        allHostUsers: users,
        isManagedEventType,
      });

      booking = dryRunBooking;
      troubleshooterData = {
        ...troubleshooterData,
        ..._troubleshooterData,
      };
    } catch (_err) {
      rethrowBookingSaveError(_err, eventTypeId, tracingLogger);
    }
  }

  const calendarSync = await syncBookingCalendarEvents({
    evt,
    booking,
    eventType,
    organizerUser,
    originalRescheduledBooking,
    allCredentials,
    isDryRun,
    skipCalendarSyncTaskCreation,
    areCalendarEventsEnabled,
    isConfirmedByDefault,
    noEmail,
    rescheduleUid,
    rescheduledBy: reqBody.rescheduledBy,
    changedOrganizer,
    skipDeleteEventsAndMeetings,
    isBookingRequestedReschedule,
    bookingLocation,
    organizerDefaultLocationUrl: organizerOrFirstDynamicGroupMemberDefaultLocationUrl,
    reqAppsStatus,
    paymentPrice: paymentAppData.price,
    tOrganizer,
    emailsAndSmsHandler,
    emailData: {
      additionalNotes,
      iCalUID,
      rescheduleReason,
      isRescheduledByBooker: reqBody.rescheduledBy === bookerEmail,
      users,
      eventNameObject,
      workflows,
      customInputs,
    },
    prismaClient: deps.prismaClient,
    logger: tracingLogger,
  });
  evt = calendarSync.evt;
  const { referencesToCreate } = calendarSync;
  let { videoCallUrl } = calendarSync;
  if (calendarSync.emailAction) bookingEmailsAndSmsTaskerAction = calendarSync.emailAction;

  const bookingRequiresPayment =
    !Number.isNaN(paymentAppData.price) &&
    paymentAppData.price > 0 &&
    !originalRescheduledBooking?.paid &&
    !!booking;

  const requestedEmailAction = await sendBookingRequestedEmails({
    evt,
    eventType,
    attendees: attendeesList,
    additionalNotes,
    organizerUsername: organizerUser.username,
    isConfirmedByDefault,
    noEmail,
    bookingRequiresPayment,
    isDryRun,
    emailsAndSmsHandler,
    logger: tracingLogger,
  });
  if (requestedEmailAction) bookingEmailsAndSmsTaskerAction = requestedEmailAction;

  if (booking.location?.startsWith("http")) {
    videoCallUrl = booking.location;
  }

  const metadata = videoCallUrl
    ? {
        videoCallUrl: getVideoCallUrlFromCalEvent(evt) || videoCallUrl,
      }
    : undefined;

  await emitBookingAuditEvent({
    booking,
    organizerUserId: organizerUser.id,
    // FIXME: It looks like hasHashedBookingLink is set to true based on the value of hashedLink when sending the request. So, technically we could remove hasHashedBookingLink usage completely
    hashedLink: hasHashedBookingLink ? (reqBody.hashedLink ?? null) : null,
    isDryRun,
    organizationId: eventOrganizationId,
    bookingEventHandler: deps.bookingEventHandler,
    originalRescheduledBooking,
    bookerEmail,
    bookerName: fullName,
  });

  const webhookData = buildBookingWebhookData({
    evt,
    eventTypeInfo,
    booking,
    originalRescheduledBooking,
    rescheduleUid,
    metadata,
    reqBodyMetadata: reqBody.metadata,
    eventTypeId,
    rescheduledBy: reqBody.rescheduledBy,
    assignmentReason,
  });

  if (bookingRequiresPayment) {
    const payment = await handleBookingPayment({
      booking,
      evt,
      eventType,
      organizerUser,
      paymentAppData,
      prismaClient: deps.prismaClient,
      bookerName: fullName,
      bookerEmail,
      bookerPhoneNumber,
      language,
      isDryRun,
      webhook: { triggerForUser, eventTypeId, teamId, orgId, platformClientId, webhookData, traceContext },
      workflow: {
        workflows,
        smsReminderNumber,
        rescheduleReason,
        metadata,
        bookerUrl,
        isNormalBookingOrFirstRecurringSlot,
      },
      logger: tracingLogger,
    });
    // TODO: Refactor better so this booking object is not passed
    // all around and instead the individual fields are sent as args.
    const bookingResponse = {
      ...booking,
      user: {
        ...booking.user,
        email: null,
      },
      videoCallUrl: metadata?.videoCallUrl,
      // Ensure seatReferenceUid is properly typed as string | null
      seatReferenceUid: evt.attendeeSeatId,
    };

    return {
      ...bookingResponse,
      ...luckyUserResponse,
      message: "Payment required",
      paymentRequired: true,
      paymentUid: payment?.uid,
      paymentId: payment?.id,
      isDryRun,
      ...(isDryRun ? { troubleshooterData } : {}),
    };
  }

  tracingLogger.debug(`Booking ${organizerUser.username} completed`);

  await triggerBookingWebhooks({
    booking,
    originalRescheduledBooking,
    rescheduleUid,
    isConfirmedByDefault,
    calEventResponses: reqBody.calEventResponses,
    subscriberOptions,
    subscriberOptionsMeetingEnded,
    subscriberOptionsMeetingStarted,
    eventTrigger,
    webhookData,
    isDryRun,
    traceContext,
    logger: tracingLogger,
  });

  if (!booking) throw new HttpError({ statusCode: 400, message: "Booking failed" });

  await runPostBookingTasks({
    booking,
    evt,
    eventType,
    metadata,
    referencesToCreate,
    rescheduleReason,
    bookerUrl,
    workflows,
    smsReminderNumber,
    isConfirmedByDefault,
    isNormalBookingOrFirstRecurringSlot,
    rescheduleUid,
    noEmail,
    isDryRun,
    noShow: { triggerForUser, organizerUserId: organizerUser.id, eventTypeId, teamId, orgId },
    analytics: {
      credentials: allCredentials,
      rawBookingData,
      bookingInfo: { name: fullName, email: bookerEmail },
      isTeamEventType,
    },
    tasker: {
      action: bookingEmailsAndSmsTaskerAction,
      conferenceCredentialId,
      platformClientId,
      platformRescheduleUrl,
      platformCancelUrl,
      platformBookingUrl,
      isRescheduledByBooker: reqBody.rescheduledBy === bookerEmail,
    },
    prismaClient: deps.prismaClient,
    featuresRepository: deps.featuresRepository,
    bookingEmailAndSmsTasker: deps.bookingEmailAndSmsTasker,
    traceContext,
    logger: tracingLogger,
  });
  // TODO: Refactor better so this booking object is not passed
  // all around and instead the individual fields are sent as args.
  const bookingResponse = {
    ...booking,
    user: {
      ...booking.user,
      email: null,
    },
    paymentRequired: false,
  };

  return {
    ...bookingResponse,
    ...luckyUserResponse,
    isDryRun,
    ...(isDryRun ? { troubleshooterData } : {}),
    references: referencesToCreate,
    seatReferenceUid: evt.attendeeSeatId,
    videoCallUrl: metadata?.videoCallUrl,
  };
}

/**
 * Takes care of creating/rescheduling non-recurring, non-instant bookings. Such bookings could be TeamBooking, UserBooking, SeatedUserBooking, SeatedTeamBooking, etc.
 * We can't name it CoreBookingService because non-instant booking also creates a booking but it is entirely different from the regular booking.
 * We are open to renaming it to something more descriptive.
 */
export class RegularBookingService implements IBookingService {
  constructor(private readonly deps: IBookingServiceDependencies) {}

  async createBooking(input: { bookingData: CreateRegularBookingData; bookingMeta?: CreateBookingMeta }) {
    return handler({ bookingData: input.bookingData, ...input.bookingMeta }, this.deps);
  }

  async rescheduleBooking(input: { bookingData: CreateRegularBookingData; bookingMeta?: CreateBookingMeta }) {
    return handler({ bookingData: input.bookingData, ...input.bookingMeta }, this.deps);
  }

  /**
   * @deprecated Exists only till API v1 is removed.
   */
  async createBookingForApiV1(input: {
    bookingData: CreateRegularBookingData;
    bookingMeta?: CreateBookingMeta;
    bookingDataSchemaGetter: BookingDataSchemaGetter;
  }) {
    const bookingMeta = input.bookingMeta ?? {};
    return handler(
      {
        bookingData: input.bookingData,
        ...bookingMeta,
      },
      this.deps,
      input.bookingDataSchemaGetter
    );
  }
}
