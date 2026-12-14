import type { AppContext } from "@/app/context-types";
import { isPersonInput } from "@/threads/kind-behavior";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import { and, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { readInboundMessageSender } from "@/chat/task-execution/message-sender";
import type { ThreadMessageMeta } from "@/chat/state/thread";
import type { InboundMessage } from "@/chat/task-execution/store";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";
import { hasParentMessageAuthor } from "./parent-message";
import { readParentMessage, type ParentMessage } from "./parent-message-input";
import {
  AGENT_MESSAGE_EVENT_TYPE,
  isAgentUpdateEventType,
} from "./result-event-type";
import type { ChildAgentSender } from "./types";

const parent = alias(juniorThreads, "parent");

type ChildAgentInput = {
  kind: "message" | "reply";
  senderId: string;
};

function childAgentInputKind(
  namespace: string | undefined,
  eventType: string | undefined,
  watchId: string | undefined,
): ChildAgentInput["kind"] | undefined {
  if (namespace !== CORE_EVENT_NAMESPACE || !eventType) {
    return undefined;
  }
  if (eventType === AGENT_MESSAGE_EVENT_TYPE) {
    return "message";
  }
  return isAgentUpdateEventType(eventType) && watchId === undefined
    ? "reply"
    : undefined;
}

export function childAgentInput(
  message: InboundMessage,
): ChildAgentInput | undefined {
  const metadata = message.input.metadata;
  if (!isEventMailboxMetadata(metadata)) {
    return undefined;
  }
  const kind = childAgentInputKind(
    metadata.event.namespace,
    metadata.event.eventType,
    metadata.event.subscriptionId,
  );
  return kind ? { kind, senderId: metadata.event.identifier } : undefined;
}

export function isStopResult(message: {
  input: { metadata?: Record<string, unknown> | undefined };
}): boolean {
  const metadata = message.input.metadata;
  return (
    isEventMailboxMetadata(metadata) &&
    metadata.event.namespace === CORE_EVENT_NAMESPACE &&
    isAgentUpdateEventType(metadata.event.eventType) &&
    metadata.event.status === "stopped"
  );
}

export function isChildAgentEvent(
  meta:
    | Pick<ThreadMessageMeta, "eventNamespace" | "eventType" | "eventWatchId">
    | undefined,
): boolean {
  return Boolean(
    childAgentInputKind(
      meta?.eventNamespace,
      meta?.eventType,
      meta?.eventWatchId,
    ),
  );
}

export type ChildInputDropFacts = {
  childStops: ReadonlyMap<string, Date | null>;
  senderStops: ReadonlyMap<string, Date>;
};

function claimedParentEdge(
  message: InboundMessage,
  parentMessage: ParentMessage,
): string | undefined {
  return hasParentMessageAuthor(message, parentMessage)
    ? parentEdgeKey(message.conversationId, parentMessage.parentConversationId)
    : undefined;
}

function parentEdgeKey(
  childConversationId: string,
  parentConversationId: string,
): string {
  return JSON.stringify([childConversationId, parentConversationId]);
}

function skippableReplySender(message: InboundMessage): string | undefined {
  if (childAgentInput(message)?.kind !== "reply" || isStopResult(message)) {
    return undefined;
  }
  return readInboundMessageSender(message)?.conversationId;
}

export async function readChildInputDropFacts(
  app: Pick<AppContext, "sql">,
  messages: readonly InboundMessage[],
): Promise<ChildInputDropFacts> {
  const childIds = new Set<string>();
  const parentIds = new Set<string>();
  const senderIds = new Set<string>();
  for (const message of messages) {
    const parentMessage = readParentMessage(message);
    if (parentMessage) {
      if (claimedParentEdge(message, parentMessage)) {
        childIds.add(message.conversationId);
        parentIds.add(parentMessage.parentConversationId);
      }
      continue;
    }
    const sender = skippableReplySender(message);
    if (sender) {
      senderIds.add(sender);
    }
  }
  const db = app.sql.db();
  const [children, senders] = await Promise.all([
    childIds.size > 0
      ? db
          .select({
            conversationId: juniorThreads.conversationId,
            parentConversationId: parent.conversationId,
            stoppedAt: juniorThreads.stoppedAt,
          })
          .from(juniorThreads)
          .innerJoin(
            parent,
            eq(parent.conversationId, juniorThreads.parentConversationId),
          )
          .where(
            and(
              inArray(juniorThreads.conversationId, [...childIds]),
              inArray(parent.conversationId, [...parentIds]),
            ),
          )
      : [],
    senderIds.size > 0
      ? db
          .select({
            conversationId: juniorThreads.conversationId,
            stoppedAt: juniorThreads.stoppedAt,
          })
          .from(juniorThreads)
          .where(inArray(juniorThreads.conversationId, [...senderIds]))
      : [],
  ]);
  return {
    childStops: new Map(
      children.map((row) => [
        parentEdgeKey(row.conversationId, row.parentConversationId),
        row.stoppedAt,
      ]),
    ),
    senderStops: new Map(
      senders.flatMap((row) =>
        row.stoppedAt ? [[row.conversationId, row.stoppedAt]] : [],
      ),
    ),
  };
}

export function isDroppedChildInput(
  message: InboundMessage,
  facts: ChildInputDropFacts,
): boolean {
  if (isPersonInput(message.source)) {
    return false;
  }
  const parentMessage = readParentMessage(message);
  if (parentMessage) {
    const edge = claimedParentEdge(message, parentMessage);
    if (!edge || !facts.childStops.has(edge)) {
      return true;
    }
    const stoppedAtMs = facts.childStops.get(edge)?.getTime();
    return stoppedAtMs !== undefined && message.receivedAtMs <= stoppedAtMs;
  }
  const sender = skippableReplySender(message);
  const senderStoppedAtMs = sender
    ? facts.senderStops.get(sender)?.getTime()
    : undefined;
  return (
    senderStoppedAtMs !== undefined && message.createdAtMs >= senderStoppedAtMs
  );
}

export async function readChildThreadSender(
  app: Pick<AppContext, "sql">,
  childConversationId: string,
): Promise<ChildAgentSender | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      agentName: juniorAgentBindings.name,
      parentConversationId: parent.conversationId,
      grandparentConversationId: parent.parentConversationId,
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .innerJoin(
      parent,
      eq(parent.conversationId, juniorThreads.parentConversationId),
    )
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childConversationId, juniorThreads.conversationId),
    )
    .where(eq(juniorThreads.conversationId, childConversationId));
  return row
    ? {
        ...(row.agentName ? { agentName: row.agentName } : undefined),
        childConversationId,
        parentConversationId: row.parentConversationId,
        ...(row.grandparentConversationId ? undefined : { parentIsRoot: true }),
        ...(row.title ? { title: row.title } : undefined),
      }
    : undefined;
}

export async function getChildAgentInputSender(
  app: Pick<AppContext, "sql" | "stores">,
  message: InboundMessage,
  input: ChildAgentInput,
): Promise<ChildAgentSender | undefined> {
  const sender = await readChildThreadSender(app, input.senderId);
  return sender?.parentConversationId === message.conversationId
    ? sender
    : undefined;
}
