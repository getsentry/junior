import type { ObjectLinkApp } from "@/chat/object-cards/link-types";
import { normalizeEventIdentifier, type User } from "@sentry/junior-plugin-api";
import { viewerCanViewPluginLink } from "@/chat/object-cards/resolve";
import {
  eventWatchUnavailable,
  type EventCatalog,
} from "@/chat/events/catalog";

export interface SnoozeResource {
  events: readonly string[];
  phrases: Readonly<Record<string, string>>;
  identifier: string;
  namespace: string;
  resourceType: string;
}

export function snoozeSubjectResource(
  catalog: EventCatalog,
  url: string,
): SnoozeResource | undefined {
  for (const [namespace, registration] of Object.entries(catalog)) {
    const found = registration.resourceForUrl?.(url);
    if (!found) continue;
    const resourceType = registration.resourceTypes.find(
      (candidate) => candidate.type === found.resourceType,
    );
    if (
      !resourceType ||
      eventWatchUnavailable(catalog, namespace, resourceType.type)
    ) {
      return undefined;
    }
    const phrases: Record<string, string> = {};
    for (const eventType of resourceType.supportedEvents) {
      const phrase = registration.events[eventType]?.phrase;
      if (phrase) phrases[eventType] = phrase;
    }
    return {
      events: resourceType.supportedEvents,
      phrases,
      identifier: normalizeEventIdentifier(registration, found.identifier),
      namespace,
      resourceType: resourceType.type,
    };
  }
  return undefined;
}

export async function viewerSnoozeResource(
  app: ObjectLinkApp,
  viewer: User,
  catalog: EventCatalog,
  url: string,
): Promise<SnoozeResource | undefined> {
  const resource = snoozeSubjectResource(catalog, url);
  return resource &&
    URL.canParse(url) &&
    (await viewerCanViewPluginLink(
      app,
      viewer,
      new URL(url),
      resource.namespace,
    ))
    ? resource
    : undefined;
}
