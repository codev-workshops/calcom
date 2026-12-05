import { eventTypeAppMetadataOptionalSchema } from "@calcom/app-store/zod-utils";
import type { EventManagerUser } from "@calcom/features/bookings/lib/EventManager";
import EventManager, { placeholderCreatedEvent } from "@calcom/features/bookings/lib/EventManager";
import { getVideoCallUrlFromCalEvent } from "@calcom/lib/CalEventParser";
import type { EventTypeMetadata, PlatformClientParams } from "@calcom/prisma/zod-utils";
import type { AdditionalInformation, CalendarEvent } from "@calcom/types/Calendar";
import type { CreateUpdateResult } from "@calcom/types/EventManager";

export async function scheduleCalendarEvents({
  user,
  evt,
  eventTypeMetadata,
  platformClientParams,
}: {
  user: EventManagerUser;
  evt: CalendarEvent;
  eventTypeMetadata: EventTypeMetadata;
  platformClientParams?: PlatformClientParams;
}): Promise<CreateUpdateResult> {
  const apps = eventTypeAppMetadataOptionalSchema.parse(eventTypeMetadata?.apps);
  const eventManager = new EventManager(user, apps);
  const areCalendarEventsEnabled = platformClientParams?.areCalendarEventsEnabled ?? true;
  return areCalendarEventsEnabled ? await eventManager.create(evt) : placeholderCreatedEvent;
}

export function haveAllCalendarEventsFailed(results: CreateUpdateResult["results"]): boolean {
  return results.length > 0 && results.every((res) => !res.success);
}

export function getCreatedEventMetadata(results: CreateUpdateResult["results"]): AdditionalInformation {
  const metadata: AdditionalInformation = {};
  if (results.length) {
    // TODO: Handle created event metadata more elegantly
    metadata.hangoutLink = results[0].createdEvent?.hangoutLink;
    metadata.conferenceData = results[0].createdEvent?.conferenceData;
    metadata.entryPoints = results[0].createdEvent?.entryPoints;
  }
  return metadata;
}

export function getMeetingUrl(evt: CalendarEvent, metadata: AdditionalInformation): string {
  const videoCallUrl = metadata.hangoutLink ? metadata.hangoutLink : evt.videoCallData?.url || "";
  return getVideoCallUrlFromCalEvent(evt) || videoCallUrl;
}
