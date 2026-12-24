import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { CoreRegistration } from "@/chat/core-hooks/core-registration";
import { artifactsRegistration } from "@/artifacts/registration";
import { automationsRegistration } from "@/automations/registration";
import { bashWaitsRegistration } from "@/chat/bash-waits/registration";
import { isDistillationAvailable } from "@/chat/distillation/preference";
import { distillationRegistration } from "@/chat/distillation/registration";
import { eventSearchRegistration } from "@/threads/event-embedding";
import { eventEmbeddingModelId } from "@/threads/event-embedding-config";
import {
  createMemoryRegistration,
  memoryRegistration,
} from "@/chat/memory/registration";
import { inboxRegistration } from "@/inbox/registration";
import { mentionedPeopleRegistration } from "@/chat/mentioned-people/registration";
import { createInboxItemShow } from "@/chat/slack/inbox-item-show";
import { notificationsRegistration } from "@/chat/notifications/task";
import { liveActivitiesRegistration } from "@/chat/notifications/live-activities/registration";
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
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "coreRegistrations"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackAdapter"
    | "slackWorkspace"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "threadLinkTypes"
  >,
): CoreRegistration[] {
  return [
    artifactsRegistration(app),
    automationsRegistration(app),
    bashWaitsRegistration(),
    ...(isDistillationAvailable(app) ? [distillationRegistration(app)] : []),
    eventSearchRegistration(app, {
      embeddingModelId: eventEmbeddingModelId(app),
    }),
    inboxRegistration(app, {
      show: createInboxItemShow(app, () => app.slackAdapter()),
    }),
    memoryRegistration(app),
    mentionedPeopleRegistration(app),
    relatedThreadsRegistration(app),
    slackMessagesRegistration(app),
    spaceInstructionsRegistration(app),
    todosRegistration(app),
    notificationsRegistration(app),
    ...(app.apns ? [liveActivitiesRegistration(app)] : []),
  ];
}
