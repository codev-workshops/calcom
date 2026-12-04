import { metadata as GoogleMeetMetadata } from "@calcom/app-store/googlevideo/_metadata";
import { MeetLocationType } from "@calcom/app-store/locations";
import { eventTypeAppMetadataOptionalSchema } from "@calcom/app-store/zod-utils";
import EventManager, { placeholderCreatedEvent } from "@calcom/features/bookings/lib/EventManager";
import type { getAllWorkflowsFromEventType } from "@calcom/features/ee/workflows/lib/getAllWorkflowsFromEventType";
import { WorkflowRepository } from "@calcom/features/ee/workflows/repositories/WorkflowRepository";
import type { EventNameObjectType } from "@calcom/features/eventtypes/lib/eventNaming";
import { getVideoCallUrlFromCalEvent } from "@calcom/lib/CalEventParser";
import { getPiiFreeCalendarEvent } from "@calcom/lib/piiFreeData";
import { safeStringify } from "@calcom/lib/safeStringify";
import { getTimeFormatStringFromUserTimeFormat } from "@calcom/lib/timeFormat";
import type { PrismaClient } from "@calcom/prisma";
import type { DestinationCalendar } from "@calcom/prisma/client";
import type { AdditionalInformation, CalEventResponses, CalendarEvent, Person } from "@calcom/types/Calendar";
import type { EventResult, PartialReference } from "@calcom/types/EventManager";
import type { TFunction } from "i18next";
import type { Logger } from "tslog";
import {
  BookingActionMap,
  type BookingActionType,
  type BookingEmailSmsHandler,
} from "../../BookingEmailSmsHandler";
import { getAllCredentialsIncludeServiceAccountKey } from "../../getAllCredentialsForUsersOnEvent/getAllCredentials";
import { refreshCredentials } from "../../getAllCredentialsForUsersOnEvent/refreshCredentials";
import { addVideoCallDataToEvent } from "../../handleNewBooking/addVideoCallDataToEvent";
import type { ReqAppsStatus } from "../../handleNewBooking/getBookingData";
import type { getCustomInputsResponses } from "../../handleNewBooking/getCustomInputsResponses";
import type { getEventType } from "../../handleNewBooking/getEventType";
import { getVideoCallDetails } from "../../handleNewBooking/getVideoCallDetails";
import { handleAppsStatus } from "../../handleNewBooking/handleAppsStatus";
import type { UsersWithDelegationCredentials } from "../../handleNewBooking/loadAndValidateUsers";
import type { BookingType } from "../../handleNewBooking/originalRescheduledBookingUtils";
import type { CreatedBooking } from "./persistBooking";

type BookingEventType = Awaited<ReturnType<typeof getEventType>>;
type OrganizerUser = UsersWithDelegationCredentials[number];
type OriginalBooking = NonNullable<BookingType>;
type BookingWorkflows = Awaited<ReturnType<typeof getAllWorkflowsFromEventType>>;
type EventManagerApps = ReturnType<typeof eventTypeAppMetadataOptionalSchema.parse>;
export type BookingEventResult = EventResult<AdditionalInformation & { url?: string; iCalUID?: string }>;
type VideoCallUrl = string | null | undefined;

export const buildDryRunEventManager = () => {
  return {
    create: async () => ({ results: [], referencesToCreate: [] }),
    reschedule: async () => ({ results: [], referencesToCreate: [] }),
  };
};

export type CalendarSyncParams = {
  evt: CalendarEvent;
  booking: CreatedBooking;
  eventType: BookingEventType;
  organizerUser: OrganizerUser;
  originalRescheduledBooking: BookingType;
  allCredentials: Awaited<ReturnType<typeof getAllCredentialsIncludeServiceAccountKey>>;
  isDryRun: boolean;
  skipCalendarSyncTaskCreation: boolean;
  areCalendarEventsEnabled: boolean;
  isConfirmedByDefault: boolean;
  noEmail: boolean | undefined;
  rescheduleUid: string | null | undefined;
  rescheduledBy: string | undefined;
  changedOrganizer: boolean;
  skipDeleteEventsAndMeetings: boolean;
  isBookingRequestedReschedule: boolean;
  bookingLocation: string | null | undefined;
  organizerDefaultLocationUrl: string | null | undefined;
  reqAppsStatus: ReqAppsStatus;
  paymentPrice: number;
  tOrganizer: TFunction;
  emailsAndSmsHandler: BookingEmailSmsHandler;
  emailData: {
    additionalNotes: string | null | undefined;
    iCalUID: string;
    rescheduleReason: string | undefined;
    isRescheduledByBooker: boolean;
    users: OrganizerUser[];
    eventNameObject: EventNameObjectType;
    workflows: BookingWorkflows;
    customInputs: ReturnType<typeof getCustomInputsResponses>;
  };
  prismaClient: PrismaClient;
  logger: Logger<unknown>;
};

export type CalendarSyncResult = {
  evt: CalendarEvent;
  referencesToCreate: PartialReference[];
  videoCallUrl: VideoCallUrl;
  emailAction?: BookingActionType;
};

type EventManagerLike =
  | Pick<EventManager, "create" | "reschedule">
  | ReturnType<typeof buildDryRunEventManager>;

type GoogleMeetParams = {
  results: BookingEventResult[];
  referencesToCreate: PartialReference[];
  getHangoutLink: (googleCalResult: BookingEventResult | undefined) => string | undefined;
  tOrganizer: TFunction;
  logger: Logger<unknown>;
};

/**
 * Adds the Google Meet result and references for a Google Meet location, based on the Google Calendar result.
 * We use the original booking location since the evt location changes to daily.
 */
export function applyGoogleMeetResults({
  results,
  referencesToCreate,
  getHangoutLink,
  tOrganizer,
  logger,
}: GoogleMeetParams) {
  const googleMeetResult = {
    appName: GoogleMeetMetadata.name,
    type: "conferencing",
    uid: results[0].uid,
    originalEvent: results[0].originalEvent,
  };

  // Find index of google_calendar inside referencesToCreate
  const googleCalIndex = referencesToCreate.findIndex((ref) => ref.type === "google_calendar");
  const googleCalResult = results[googleCalIndex];

  if (!googleCalResult) {
    logger.warn("Google Calendar not installed but using Google Meet as location");
    results.push({
      ...googleMeetResult,
      success: false,
      calWarnings: [tOrganizer("google_meet_warning")],
    });
  }

  const googleHangoutLink = getHangoutLink(googleCalResult);

  if (googleHangoutLink) {
    results.push({
      ...googleMeetResult,
      success: true,
    });

    // Add google_meet to referencesToCreate in the same index as google_calendar
    referencesToCreate[googleCalIndex] = {
      ...referencesToCreate[googleCalIndex],
      meetingUrl: googleHangoutLink,
    };

    // Also create a new referenceToCreate with type video for google_meet
    referencesToCreate.push({
      type: "google_meet_video",
      meetingUrl: googleHangoutLink,
      uid: googleCalResult.uid,
      credentialId: referencesToCreate[googleCalIndex].credentialId,
    });
  } else if (googleCalResult && !googleHangoutLink) {
    results.push({
      ...googleMeetResult,
      success: false,
    });
  }
}

export function getRescheduledHangoutLink(googleCalResult: BookingEventResult | undefined) {
  return Array.isArray(googleCalResult?.updatedEvent)
    ? googleCalResult.updatedEvent[0]?.hangoutLink
    : (googleCalResult?.updatedEvent?.hangoutLink ?? googleCalResult?.createdEvent?.hangoutLink);
}

export function getCreatedHangoutLink(googleCalResult: BookingEventResult | undefined) {
  return googleCalResult?.createdEvent?.hangoutLink;
}

async function deleteOriginalHostEventsAndMeetings(
  params: CalendarSyncParams,
  originalRescheduledBooking: OriginalBooking & { user: NonNullable<OriginalBooking["user"]> },
  apps: EventManagerApps,
  previousHostDestinationCalendar: DestinationCalendar[]
) {
  const { evt, eventType, tOrganizer, logger } = params;
  const originalHostCredentials = await getAllCredentialsIncludeServiceAccountKey(
    originalRescheduledBooking.user,
    eventType
  );
  const refreshedOriginalHostCredentials = await refreshCredentials(originalHostCredentials);

  // Create EventManager with original host's credentials for deletion operations
  const originalHostEventManager = new EventManager(
    { ...originalRescheduledBooking.user, credentials: refreshedOriginalHostCredentials },
    apps
  );
  logger.debug("RescheduleOrganizerChanged: Deleting Event and Meeting for previous booking");
  // Create deletion event with original host's organizer info and original booking properties
  const deletionEvent = {
    ...evt,
    organizer: {
      id: originalRescheduledBooking.user.id,
      name: originalRescheduledBooking.user.name || "",
      email: originalRescheduledBooking.user.email,
      username: originalRescheduledBooking.user.username || undefined,
      timeZone: originalRescheduledBooking.user.timeZone,
      language: { translate: tOrganizer, locale: originalRescheduledBooking.user.locale ?? "en" },
      timeFormat: getTimeFormatStringFromUserTimeFormat(originalRescheduledBooking.user.timeFormat),
    },
    destinationCalendar: previousHostDestinationCalendar,
    // Override with original booking properties used by deletion operations
    startTime: originalRescheduledBooking.startTime.toISOString(),
    endTime: originalRescheduledBooking.endTime.toISOString(),
    uid: originalRescheduledBooking.uid,
    location: originalRescheduledBooking.location,
    responses: originalRescheduledBooking.responses
      ? (originalRescheduledBooking.responses as CalEventResponses)
      : evt.responses,
  };

  if (!params.skipCalendarSyncTaskCreation) {
    await originalHostEventManager.deleteEventsAndMeetings({
      event: deletionEvent,
      bookingReferences: originalRescheduledBooking.references,
    });
  }
}

function applySuccessfulRescheduleResults(
  params: CalendarSyncParams,
  evt: CalendarEvent,
  updateManager: { results: BookingEventResult[]; referencesToCreate: PartialReference[] },
  metadata: AdditionalInformation,
  currentVideoCallUrl: VideoCallUrl
): VideoCallUrl {
  const { results } = updateManager;
  let videoCallUrl = currentVideoCallUrl;
  if (results.length) {
    if (params.bookingLocation === MeetLocationType) {
      applyGoogleMeetResults({
        results,
        referencesToCreate: updateManager.referencesToCreate,
        getHangoutLink: getRescheduledHangoutLink,
        tOrganizer: params.tOrganizer,
        logger: params.logger,
      });
    }
    const createdOrUpdatedEvent = Array.isArray(results[0]?.updatedEvent)
      ? results[0]?.updatedEvent[0]
      : (results[0]?.updatedEvent ?? results[0]?.createdEvent);
    metadata.hangoutLink = createdOrUpdatedEvent?.hangoutLink;
    metadata.conferenceData = createdOrUpdatedEvent?.conferenceData;
    metadata.entryPoints = createdOrUpdatedEvent?.entryPoints;
    evt.appsStatus = handleAppsStatus(results, params.booking, params.reqAppsStatus);
    videoCallUrl =
      metadata.hangoutLink ||
      createdOrUpdatedEvent?.url ||
      params.organizerDefaultLocationUrl ||
      getVideoCallUrlFromCalEvent(evt) ||
      videoCallUrl;
  }

  const calendarResult = results.find((result) => result.type.includes("_calendar"));

  evt.iCalUID = Array.isArray(calendarResult?.updatedEvent)
    ? calendarResult?.updatedEvent[0]?.iCalUID
    : calendarResult?.updatedEvent?.iCalUID || undefined;

  return videoCallUrl;
}

function prepareEventForReschedule(
  params: CalendarSyncParams,
  originalRescheduledBooking: OriginalBooking
): CalendarEvent {
  const evt = addVideoCallDataToEvent(originalRescheduledBooking.references, params.evt);
  evt.rescheduledBy = params.rescheduledBy;

  if (params.changedOrganizer) {
    // location might changed and will be new created in eventManager.create (organizer default location)
    evt.videoCallData = undefined;
    // To prevent "The requested identifier already exists" error while updating event, we need to remove iCalUID
    evt.iCalUID = undefined;
    evt.hasOrganizerChanged = true;
  }
  return evt;
}

async function rescheduleCalendarEvents(
  params: CalendarSyncParams,
  originalRescheduledBooking: OriginalBooking,
  eventManager: EventManagerLike,
  apps: EventManagerApps
): Promise<CalendarSyncResult> {
  const { eventType, changedOrganizer, logger } = params;
  logger.silly("Rescheduling booking", originalRescheduledBooking.uid);
  // cancel workflow reminders from previous rescheduled booking
  await WorkflowRepository.deleteAllWorkflowReminders(originalRescheduledBooking.workflowReminders);

  const evt = prepareEventForReschedule(params, originalRescheduledBooking);

  // If organizer is changed in RR event then we need to delete the previous host destination calendar events
  const previousHostDestinationCalendar = originalRescheduledBooking?.destinationCalendar
    ? [originalRescheduledBooking?.destinationCalendar]
    : [];

  if (changedOrganizer && originalRescheduledBooking.user) {
    await deleteOriginalHostEventsAndMeetings(
      { ...params, evt },
      { ...originalRescheduledBooking, user: originalRescheduledBooking.user },
      apps,
      previousHostDestinationCalendar
    );
  }
  const updateManager = !params.skipCalendarSyncTaskCreation
    ? await eventManager.reschedule(
        evt,
        originalRescheduledBooking.uid,
        undefined,
        changedOrganizer,
        previousHostDestinationCalendar,
        params.isBookingRequestedReschedule,
        params.skipDeleteEventsAndMeetings
      )
    : placeholderCreatedEvent;
  // This gets overridden when updating the event - to check if notes have been hidden or not. We just reset this back
  // to the default description when we are sending the emails.
  evt.description = eventType.description ?? evt.description;

  const results: BookingEventResult[] = updateManager.results;

  // This gets overridden when creating the event - to check if notes have been hidden or not. We just reset this back
  // to the default description when we are sending the emails.
  evt.description = eventType.description;

  const { metadata, videoCallUrl: detailsVideoCallUrl } = getVideoCallDetails({ results });
  let videoCallUrl: VideoCallUrl = detailsVideoCallUrl;

  const isThereAnIntegrationError = results && results.some((res) => !res.success);

  if (isThereAnIntegrationError) {
    const error = {
      errorCode: "BookingReschedulingMeetingFailed",
      message: "Booking Rescheduling failed",
    };

    logger.error(
      `EventManager.reschedule failure in some of the integrations ${params.organizerUser.username}`,
      safeStringify({ error, results })
    );
  } else {
    videoCallUrl = applySuccessfulRescheduleResults(params, evt, updateManager, metadata, videoCallUrl);
  }

  evt.appsStatus = handleAppsStatus(results, params.booking, params.reqAppsStatus);

  const emailAction = await sendRescheduledEmails(params, evt, metadata, originalRescheduledBooking);

  return { evt, referencesToCreate: updateManager.referencesToCreate, videoCallUrl, emailAction };
}

async function sendRescheduledEmails(
  params: CalendarSyncParams,
  evt: CalendarEvent,
  additionalInformation: AdditionalInformation,
  originalRescheduledBooking: OriginalBooking
): Promise<BookingActionType | undefined> {
  if (params.noEmail || !params.isConfirmedByDefault || params.isDryRun) return undefined;
  const { emailData } = params;
  await params.emailsAndSmsHandler.send({
    action: BookingActionMap.rescheduled,
    data: {
      evt,
      eventType: params.eventType,
      additionalInformation,
      additionalNotes: emailData.additionalNotes,
      iCalUID: emailData.iCalUID,
      originalRescheduledBooking,
      rescheduleReason: emailData.rescheduleReason,
      isRescheduledByBooker: emailData.isRescheduledByBooker,
      users: emailData.users,
      changedOrganizer: params.changedOrganizer,
    },
  });
  return BookingActionMap.rescheduled;
}

async function applySuccessfulCreateResults(
  params: CalendarSyncParams,
  evt: CalendarEvent,
  createManager: { results: BookingEventResult[]; referencesToCreate: PartialReference[] },
  additionalInformation: AdditionalInformation,
  currentVideoCallUrl: VideoCallUrl
): Promise<VideoCallUrl> {
  const { results } = createManager;
  const { booking } = params;
  if (!results.length) return currentVideoCallUrl;

  if (params.bookingLocation === MeetLocationType) {
    applyGoogleMeetResults({
      results,
      referencesToCreate: createManager.referencesToCreate,
      getHangoutLink: getCreatedHangoutLink,
      tOrganizer: params.tOrganizer,
      logger: params.logger,
    });
  }
  // TODO: Handle created event metadata more elegantly
  additionalInformation.hangoutLink = results[0].createdEvent?.hangoutLink;
  additionalInformation.conferenceData = results[0].createdEvent?.conferenceData;
  additionalInformation.entryPoints = results[0].createdEvent?.entryPoints;
  evt.appsStatus = handleAppsStatus(results, booking, params.reqAppsStatus);
  const videoCallUrl =
    additionalInformation.hangoutLink || params.organizerDefaultLocationUrl || currentVideoCallUrl;

  if (!params.isDryRun && evt.iCalUID !== booking.iCalUID) {
    // The eventManager could change the iCalUID. At this point we can update the DB record
    await params.prismaClient.booking.update({
      where: {
        id: booking.id,
      },
      data: {
        iCalUID: evt.iCalUID || booking.iCalUID,
      },
    });
  }
  return videoCallUrl;
}

async function sendConfirmedEmails(
  params: CalendarSyncParams,
  evt: CalendarEvent,
  additionalInformation: AdditionalInformation
): Promise<BookingActionType | undefined> {
  const { eventType, emailData } = params;
  if (params.noEmail || params.isDryRun || (eventType.seatsPerTimeSlot && params.rescheduleUid)) {
    return undefined;
  }
  await params.emailsAndSmsHandler.send({
    action: BookingActionMap.confirmed,
    data: {
      eventType: {
        metadata: eventType.metadata,
        schedulingType: eventType.schedulingType,
      },
      eventNameObject: emailData.eventNameObject,
      workflows: emailData.workflows,
      evt,
      additionalInformation,
      additionalNotes: emailData.additionalNotes,
      customInputs: emailData.customInputs,
    },
  });
  return BookingActionMap.confirmed;
}

async function createCalendarEvents(
  params: CalendarSyncParams,
  eventManager: EventManagerLike
): Promise<CalendarSyncResult> {
  const { evt, booking, logger } = params;
  // Use EventManager to conditionally use all needed integrations.
  const createManager =
    params.areCalendarEventsEnabled && !params.skipCalendarSyncTaskCreation
      ? await eventManager.create(evt)
      : placeholderCreatedEvent;
  if (evt.location) {
    booking.location = evt.location;
  }
  // This gets overridden when creating the event - to check if notes have been hidden or not. We just reset this back
  // to the default description when we are sending the emails.
  evt.description = params.eventType.description;

  const results: BookingEventResult[] = createManager.results;
  let videoCallUrl: VideoCallUrl = evt.videoCallData && evt.videoCallData.url ? evt.videoCallData.url : null;
  let emailAction: BookingActionType | undefined;

  if (results.length > 0 && results.every((res) => !res.success)) {
    const error = {
      errorCode: "BookingCreatingMeetingFailed",
      message: "Booking failed",
    };

    logger.error(
      `EventManager.create failure in some of the integrations ${params.organizerUser.username}`,
      safeStringify({ error, results })
    );
  } else {
    const additionalInformation: AdditionalInformation = {};
    videoCallUrl = await applySuccessfulCreateResults(
      params,
      evt,
      createManager,
      additionalInformation,
      videoCallUrl
    );
    emailAction = await sendConfirmedEmails(params, evt, additionalInformation);
  }

  return { evt, referencesToCreate: createManager.referencesToCreate, videoCallUrl, emailAction };
}

/**
 * Creates or reschedules the calendar and video events of a saved booking through EventManager and sends the
 * matching confirmed/rescheduled emails. Unconfirmed bookings are left alone (they are created as PENDING).
 */
export async function syncBookingCalendarEvents(params: CalendarSyncParams): Promise<CalendarSyncResult> {
  const { eventType, organizerUser, originalRescheduledBooking } = params;
  // After polling videoBusyTimes, credentials might have been changed due to refreshment, so query them again.
  const credentials = await refreshCredentials(params.allCredentials);
  const apps = eventTypeAppMetadataOptionalSchema.parse(eventType?.metadata?.apps);
  const eventManager =
    !params.isDryRun && !params.skipCalendarSyncTaskCreation
      ? new EventManager({ ...organizerUser, credentials }, apps)
      : buildDryRunEventManager();

  // this is the actual rescheduling logic
  if (!eventType.seatsPerTimeSlot && originalRescheduledBooking?.uid) {
    return rescheduleCalendarEvents(params, originalRescheduledBooking, eventManager, apps);
  }
  // If it's not a reschedule, doesn't require confirmation and there's no price,
  // Create a booking
  if (params.isConfirmedByDefault) {
    return createCalendarEvents(params, eventManager);
  }
  // If isConfirmedByDefault is false, then booking can't be considered ACCEPTED and thus EventManager has no role to play. Booking is created as PENDING
  params.logger.debug(
    `EventManager doesn't need to create or reschedule event for booking ${organizerUser.username}`,
    safeStringify({
      calEvent: getPiiFreeCalendarEvent(params.evt),
      isConfirmedByDefault: params.isConfirmedByDefault,
      paymentValue: params.paymentPrice,
    })
  );
  return { evt: params.evt, referencesToCreate: [], videoCallUrl: undefined };
}

export type RequestedEmailsParams = {
  evt: CalendarEvent;
  eventType: BookingEventType;
  attendees: Person[];
  additionalNotes: string | null | undefined;
  organizerUsername: string | null;
  isConfirmedByDefault: boolean;
  noEmail: boolean | undefined;
  bookingRequiresPayment: boolean;
  isDryRun: boolean;
  emailsAndSmsHandler: BookingEmailSmsHandler;
  logger: Logger<unknown>;
};

export async function sendBookingRequestedEmails(
  params: RequestedEmailsParams
): Promise<BookingActionType | undefined> {
  const { evt } = params;
  if (params.isConfirmedByDefault || params.noEmail === true || params.bookingRequiresPayment)
    return undefined;
  params.logger.debug(
    `Emails: Booking ${params.organizerUsername} requires confirmation, sending request emails`,
    safeStringify({
      calEvent: getPiiFreeCalendarEvent(evt),
    })
  );
  if (params.isDryRun) return undefined;
  await params.emailsAndSmsHandler.send({
    action: BookingActionMap.requested,
    data: {
      evt,
      attendees: params.attendees,
      eventType: params.eventType,
      additionalNotes: params.additionalNotes,
    },
  });
  return BookingActionMap.requested;
}
