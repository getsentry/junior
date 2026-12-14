import type { AppContext } from "@/app/context-types";
import type { Actor, SubscribableResource } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import type { AgentUpdate } from "@/chat/child-agents/agent-update";
import {
  CORE_EVENT_NAMESPACE,
  type EventRegistrationInput,
} from "@/chat/events/catalog";
import { findMatchingWatches, type Watch } from "@/chat/events/store";
import { logException } from "@/chat/logging";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";

export const AGENT_RESOURCE_TYPE = "agent";

export function isAgentResourceType(resourceType: string): boolean {
  return resourceType === AGENT_RESOURCE_TYPE;
}

const AGENT_EVENTS = [AGENT_UPDATE_EVENT_TYPE];

export function starterWatchId(childConversationId: string): string {
  return `starter:${childConversationId}`;
}

export function agentEvents(): EventRegistrationInput {
  return {
    resourceTypes: [
      {
        type: AGENT_RESOURCE_TYPE,
        supportedEvents: AGENT_EVENTS,
        suggestedEvents: AGENT_EVENTS,
      },
    ],
    events: {
      [AGENT_UPDATE_EVENT_TYPE]: {
        reach: "resource",
        guidance:
          "Report only what the Watch intent asks for. Read the Conversation with readConversationEvent only when the update does not say enough.",
      },
    },
    limits: { [AGENT_RESOURCE_TYPE]: { automation: false } },
  };
}

export function agentWatch(input: {
  conversationId: string;
  title: string;
}): SubscribableResource {
  return {
    identifier: input.conversationId,
    label: `Conversation ${input.title}`,
    namespace: CORE_EVENT_NAMESPACE,
    supported_events: AGENT_EVENTS,
    suggested_events: AGENT_EVENTS,
    type: AGENT_RESOURCE_TYPE,
  };
}

export type UpdateKey =
  | { type: "turn"; turnId: string }
  | { type: "turn_failed"; turnId: string }
  | { type: "waiting"; inboxItemId: string }
  | { type: "stopped"; stoppedAtMs: number };

export function updateEventKey(conversationId: string, key: UpdateKey): string {
  const prefix = `${CORE_EVENT_NAMESPACE}:${AGENT_RESOURCE_TYPE}:${conversationId}`;
  switch (key.type) {
    case "turn":
    case "turn_failed":
      return `${prefix}:turn:${key.turnId}`;
    case "waiting":
      return `${prefix}:inbox_item:${key.inboxItemId}`;
    case "stopped":
      return `${prefix}:stopped:${key.stoppedAtMs}`;
  }
}

export type MatchedWatch = { eventType: string; watch: Watch };

export async function findUpdateWatches(
  app: Pick<AppContext, "config" | "state">,
  conversationId: string,
  nowMs: number,
  state: StateAdapter | undefined,
): Promise<MatchedWatch[]> {
  const watches = await findMatchingWatches(app, {
    eventType: AGENT_UPDATE_EVENT_TYPE,
    identifier: conversationId,
    namespace: CORE_EVENT_NAMESPACE,
    nowMs,
    state,
  });
  return watches.map((watch) => ({
    eventType: AGENT_UPDATE_EVENT_TYPE,
    watch,
  }));
}

export async function publishAgentUpdate(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  key: UpdateKey,
  options: {
    nowMs?: number;
    queue: ThreadWorkQueue;
    skip?: () => Promise<boolean>;
    starter?: Actor | false;
    state?: StateAdapter | undefined;
    update: () => Promise<AgentUpdate | undefined>;
  },
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const eventKey = updateEventKey(conversationId, key);
  let update: Promise<AgentUpdate | undefined> | undefined;
  const readUpdate = () => (update ??= options.update());
  const delivery = () => import("./agent-update-delivery");
  if (options.starter !== false) {
    const { deliverToStarter } = await delivery();
    await deliverToStarter(app, {
      actor: options.starter,
      conversationId,
      key,
      nowMs,
      queue: options.queue,
      state: options.state,
      update: readUpdate,
    });
  }
  try {
    const watches = await findUpdateWatches(
      app,
      conversationId,
      nowMs,
      options.state,
    );
    if (watches.length === 0 || (await options.skip?.())) return;
    const ready = await readUpdate();
    if (!ready) return;
    const { deliverAgentUpdate } = await delivery();
    await deliverAgentUpdate(app, {
      conversationId,
      eventKey,
      nowMs,
      queue: options.queue,
      state: options.state,
      update: ready,
      watches,
    });
  } catch (error) {
    logException(error, "conversation.watch.publish.failed", {
      "app.conversation.id": conversationId,
      "app.event.event_type": AGENT_UPDATE_EVENT_TYPE,
    });
  }
}
