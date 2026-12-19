import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  BASH_WAITS_REGISTRATION_NAME,
  bashWaitsRegistration,
} from "@/chat/bash-waits/registration";
import { distillationRegistration } from "@/chat/distillation/registration";
import { DISTILLATION_REGISTRATION_NAME } from "@/chat/distillation/events";
import { isDistillationAvailable } from "@/chat/distillation/preference";
import {
  EVENT_SEARCH_REGISTRATION_NAME,
  eventSearchRegistration,
} from "@/threads/event-embedding";
import { eventEmbeddingModelId } from "@/threads/event-embedding-config";
import {
  createMemoryRegistration,
  MEMORY_REGISTRATION_NAME,
  memoryRegistration,
} from "@/chat/memory/registration";
import {
  MENTIONED_PEOPLE_REGISTRATION_NAME,
  mentionedPeopleRegistration,
  // oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
} from "@/chat/mentioned-people/registration";
import {
  NOTIFICATIONS_REGISTRATION_NAME,
  notificationsTaskRegistration,
} from "@/chat/notifications/task";
import { readWebPushConfig } from "@/chat/notifications/web-push";
import {
  RELATED_THREADS_REGISTRATION_NAME,
  relatedThreadsRegistration,
} from "@/chat/related-threads/registration";
import {
  SPACE_INSTRUCTIONS_REGISTRATION_NAME,
  spaceInstructionsRegistration,
} from "@/spaces/registration";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { todosRegistration } from "@/chat/todos/registration";
import { TODOS_REGISTRATION_NAME } from "@/chat/todos/types";

const CORE_REGISTRATION_NAMES: ReadonlySet<string> = new Set([
  BASH_WAITS_REGISTRATION_NAME,
  DISTILLATION_REGISTRATION_NAME,
  EVENT_SEARCH_REGISTRATION_NAME,
  MEMORY_REGISTRATION_NAME,
  MENTIONED_PEOPLE_REGISTRATION_NAME,
  NOTIFICATIONS_REGISTRATION_NAME,
  RELATED_THREADS_REGISTRATION_NAME,
  SPACE_INSTRUCTIONS_REGISTRATION_NAME,
  TODOS_REGISTRATION_NAME,
]);

export function isCoreRegistrationName(name: string): boolean {
  return CORE_REGISTRATION_NAMES.has(name);
}

export function coreCliRegistrations(): PluginRegistration[] {
  return [createMemoryRegistration()];
}

export function apiRoutePrefix(name: string): string {
  return isCoreRegistrationName(name) ? `/api/${name}` : `/api/plugins/${name}`;
}

export function coreRegistrations(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
): PluginRegistration[] {
  return [
    bashWaitsRegistration(),
    eventSearchRegistration(app, {
      embeddingModelId: eventEmbeddingModelId(app),
    }),
    memoryRegistration(app),
    mentionedPeopleRegistration(app),
    relatedThreadsRegistration(app),
    spaceInstructionsRegistration(app),
    todosRegistration(app),
    ...(readWebPushConfig(app) ? [notificationsTaskRegistration(app)] : []),
    ...(isDistillationAvailable(app) ? [distillationRegistration(app)] : []),
  ];
}
