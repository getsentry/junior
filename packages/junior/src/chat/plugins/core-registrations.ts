/**
 * Core features that use the plugin registration shape, so they reach the
 * same hook sites as app plugins. Package discovery never loads them, and an
 * app plugin cannot use their names.
 */
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  EVENT_SEARCH_REGISTRATION_NAME,
  eventSearchTaskRegistration,
} from "@/chat/conversations/event-embedding";
import { eventEmbeddingModelId } from "@/chat/conversations/event-embedding-config";
import {
  INJECTION_SCAN_REGISTRATION_NAME,
  injectionScanRegistration,
} from "@/chat/injection-scan/registration";
import {
  createMemoryRegistration,
  MEMORY_REGISTRATION_NAME,
  memoryRegistration,
} from "@/chat/memory/registration";
import {
  NOTIFICATIONS_REGISTRATION_NAME,
  notificationsTaskRegistration,
} from "@/chat/notifications/task";
import { readWebPushConfig } from "@/chat/notifications/web-push";
import {
  RELATED_CONVERSATIONS_REGISTRATION_NAME,
  relatedConversationsRegistration,
} from "@/chat/related-conversations/registration";
import {
  SPACE_INSTRUCTIONS_REGISTRATION_NAME,
  spaceInstructionsRegistration,
} from "@/chat/spaces/registration";
import { todosRegistration } from "@/chat/todos/registration";
import { TODOS_REGISTRATION_NAME } from "@/chat/todos/types";

// The name of every core registration, whatever the config enables.
const CORE_REGISTRATION_NAMES: ReadonlySet<string> = new Set([
  EVENT_SEARCH_REGISTRATION_NAME,
  INJECTION_SCAN_REGISTRATION_NAME,
  MEMORY_REGISTRATION_NAME,
  NOTIFICATIONS_REGISTRATION_NAME,
  RELATED_CONVERSATIONS_REGISTRATION_NAME,
  SPACE_INSTRUCTIONS_REGISTRATION_NAME,
  TODOS_REGISTRATION_NAME,
]);

/** Return whether a core feature owns this registration name. */
export function isCoreRegistrationName(name: string): boolean {
  return CORE_REGISTRATION_NAMES.has(name);
}

/**
 * Return the core registrations that add CLI commands. They read no config,
 * so the CLI lists commands before a command builds its app context.
 */
export function coreCliRegistrations(): PluginRegistration[] {
  return [createMemoryRegistration()];
}

/**
 * Return where the dashboard mounts the API routes of a registration. Core
 * features own a top-level `/api` path.
 */
export function apiRoutePrefix(name: string): string {
  return isCoreRegistrationName(name) ? `/api/${name}` : `/api/plugins/${name}`;
}

/**
 * Return enabled core registrations: event search, the injection scan,
 * Memory, related Conversations, Space instructions, To-dos, and reply
 * notifications. Event search always stores lexemes, which cost no provider
 * call. It embeds events only when event embeddings are enabled.
 */
export function coreRegistrations(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
): PluginRegistration[] {
  return [
    eventSearchTaskRegistration(app, {
      embeddingModelId: eventEmbeddingModelId(app),
    }),
    injectionScanRegistration,
    memoryRegistration(app),
    relatedConversationsRegistration(app),
    spaceInstructionsRegistration(app),
    todosRegistration(app),
    ...(readWebPushConfig(app) ? [notificationsTaskRegistration(app)] : []),
  ];
}
