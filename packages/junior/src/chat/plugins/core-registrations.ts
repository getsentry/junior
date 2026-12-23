import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { CoreRegistration } from "@/chat/plugins/core-registration";
import { automationsRegistration } from "@/automations/registration";
import { bashWaitsRegistration } from "@/chat/bash-waits/registration";
import { eventSearchRegistration } from "@/threads/event-embedding";
import { eventEmbeddingModelId } from "@/threads/event-embedding-config";
import {
  createMemoryRegistration,
  memoryRegistration,
} from "@/chat/memory/registration";
import { inboxRegistration } from "@/inbox/registration";
import { mentionedPeopleRegistration } from "@/chat/mentioned-people/registration";
import { notificationsTaskRegistration } from "@/chat/notifications/task";
import { readPushConfig } from "@/chat/notifications/push";
import { liveActivitiesRegistration } from "@/live-activities/registration";
import { relatedThreadsRegistration } from "@/chat/related-threads/registration";
import { slackMessagesRegistration } from "@/chat/slack/registration";
import { spaceInstructionsRegistration } from "@/spaces/registration";
import { todosRegistration } from "@/chat/todos/registration";

export function coreCliRegistrations(): PluginRegistration[] {
  return [createMemoryRegistration()];
}

export function coreRegistrations(
  app: Pick<
    AppContext,
    | "apns"
    | "catalog"
    | "config"
    | "coreRegistrations"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackAdapter"
    | "slackBotTeamIds"
    | "slackTeamDomains"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "threadLinkTypes"
  >,
): CoreRegistration[] {
  return [
    automationsRegistration(app),
    bashWaitsRegistration(),
    eventSearchRegistration(app, {
      embeddingModelId: eventEmbeddingModelId(app),
    }),
    inboxRegistration(app),
    memoryRegistration(app),
    mentionedPeopleRegistration(app),
    relatedThreadsRegistration(app),
    slackMessagesRegistration(app),
    spaceInstructionsRegistration(app),
    todosRegistration(app),
    ...(readPushConfig(app) ? [notificationsTaskRegistration(app)] : []),
    ...(app.apns ? [liveActivitiesRegistration(app)] : []),
  ];
}
