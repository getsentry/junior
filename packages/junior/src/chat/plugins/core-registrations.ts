import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { bashWaitsRegistration } from "@/chat/bash-waits/registration";
import { eventSearchRegistration } from "@/threads/event-embedding";
import { eventEmbeddingModelId } from "@/threads/event-embedding-config";
import {
  createMemoryRegistration,
  memoryRegistration,
} from "@/chat/memory/registration";
import { mentionedPeopleRegistration } from "@/chat/mentioned-people/registration";
import { notificationsTaskRegistration } from "@/chat/notifications/task";
import { readWebPushConfig } from "@/chat/notifications/web-push";
import { relatedThreadsRegistration } from "@/chat/related-threads/registration";
import { spaceInstructionsRegistration } from "@/spaces/registration";
import { todosRegistration } from "@/chat/todos/registration";

export function coreCliRegistrations(): PluginRegistration[] {
  return [createMemoryRegistration()];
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
  ];
}
