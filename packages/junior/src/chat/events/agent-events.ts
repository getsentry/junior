import type { SubscribableResource } from "@sentry/junior-plugin-api";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/events/agent-event-type";
import {
  CORE_EVENT_NAMESPACE,
  type EventRegistrationInput,
} from "@/chat/events/catalog";

export const AGENT_RESOURCE_TYPE = "agent";

export function isAgentResourceType(resourceType: string): boolean {
  return resourceType === AGENT_RESOURCE_TYPE;
}

const AGENT_EVENTS = [AGENT_UPDATE_EVENT_TYPE];

export function starterWatchId(childThreadId: string): string {
  return `starter:${childThreadId}`;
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
          "Report only what the Watch intent asks for. Read the Thread with readThreadEvent only when the update does not say enough.",
      },
    },
    limits: { [AGENT_RESOURCE_TYPE]: { automation: false } },
  };
}

export function agentWatch(input: {
  threadId: string;
  title: string;
}): SubscribableResource {
  return {
    identifier: input.threadId,
    label: `Thread ${input.title}`,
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

export function updateEventKey(threadId: string, key: UpdateKey): string {
  const prefix = `${CORE_EVENT_NAMESPACE}:${AGENT_RESOURCE_TYPE}:${threadId}`;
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
