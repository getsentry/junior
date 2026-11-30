/**
 * Conversation-message persistence and hydration.
 */
import type { AppContext } from "@/app/context-types";
import { createHash } from "node:crypto";
import { scheduleConversationTitle } from "@/chat/services/conversation-title";
import { projectConversationMessages } from "./message-projection";
import type {
  ConversationMessage,
  ThreadConversationState,
} from "@/chat/state/conversation";
import type { ConversationEventStore } from "./history";

/** Author role of a visible conversation message. */
export type ConversationMessageRole = "user" | "assistant" | "system";

/** A source message to record; identity is `(conversationId, messageId)`. */
export interface NewConversationMessage {
  messageId: string;
  role: ConversationMessageRole;
  text: string;
  authorIdentityId?: string;
  meta?: Record<string, unknown>;
  createdAtMs: number;
}

/** Serialize one in-memory message into its event-backed write shape. */
export function toStoredConversationMessage(
  message: ConversationMessage,
): NewConversationMessage {
  const meta: Record<string, unknown> = {};
  if (message.author) meta["author"] = message.author;
  const { replied, ...restMeta } = message.meta ?? {};
  Object.assign(meta, restMeta);
  if (replied === false) meta["replied"] = false;
  return {
    messageId: message.id,
    role: message.role,
    text: message.text,
    ...(message.authorIdentityId
      ? { authorIdentityId: message.authorIdentityId }
      : undefined),
    ...(Object.keys(meta).length > 0 ? { meta } : undefined),
    createdAtMs: message.createdAtMs,
  };
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalJson(item)]),
  );
}

// The state that a `message_updated` row records. `message_handled` records
// a reply, so a `replied` flip is not a change. Canonical JSON drops
// undefined keys, which stored meta never has.
function messageUpdateKey(message: NewConversationMessage): string {
  const { replied: _replied, ...meta } = message.meta ?? {};
  const state = {
    ...message,
    meta: Object.keys(meta).length > 0 ? meta : undefined,
  };
  return createHash("sha256")
    .update(JSON.stringify(canonicalJson(state)))
    .digest("hex")
    .slice(0, 32);
}

/** Hydrate the current message working set from canonical conversation events. */
export async function hydrateConversationMessages(
  app: Pick<AppContext, "stores">,
  args: {
    conversation: ThreadConversationState;
    conversationId: string | undefined;
  },
): Promise<void> {
  if (!args.conversationId) {
    args.conversation.messages = [];
    return;
  }
  const history = await app.stores.events.loadMessageHistory(
    args.conversationId,
  );
  args.conversation.historyFromSeq =
    history.historyFromSeq > 0 ? history.historyFromSeq : undefined;
  args.conversation.messages = projectConversationMessages(history);
}

/** Save where the trimmed Message window starts, so later loads skip older Messages. */
export async function persistConversationMessageWindow(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    historyFromSeq: number;
  },
): Promise<void> {
  await app.stores.events.append(args.conversationId, [
    {
      data: {
        type: "messages_summarized",
        historyFromSeq: args.historyFromSeq,
        // Older deploys require this array. Keep it so a rollback or a
        // mixed-version deploy can still decode the row.
        compactions: [],
      },
      createdAtMs: Date.now(),
    },
  ]);
}

/** Append new messages and handled markers idempotently. */
export async function persistConversationMessages(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    conversation: ThreadConversationState;
    conversationId: string | undefined;
    repliedAtMs?: number;
  },
): Promise<void> {
  if (!args.conversationId || args.conversation.messages.length === 0) return;

  await appendConversationMessages(app.stores.events, {
    ...args,
    conversationId: args.conversationId,
  });
  // Single automatic title path: start once after durable human transcript.
  scheduleConversationTitle(app, {
    conversation: args.conversation,
    conversationId: args.conversationId,
  });
}

/** Append visible message facts through a caller-owned event-store transaction. */
export async function appendConversationMessages(
  eventStore: ConversationEventStore,
  args: {
    conversation: ThreadConversationState;
    conversationId: string;
    repliedAtMs?: number;
  },
): Promise<void> {
  if (args.conversation.messages.length === 0) return;

  const history = await eventStore.loadMessageHistory(args.conversationId);
  const existingMessages = new Map(
    projectConversationMessages(history).map((message) => [
      message.id,
      message,
    ]),
  );
  const handledAtMs = args.repliedAtMs ?? Date.now();
  const events = args.conversation.messages.flatMap((message) => {
    const stored = toStoredConversationMessage(message);
    const existing = existingMessages.get(stored.messageId);
    const updateKey = messageUpdateKey(stored);
    const changed =
      existing !== undefined &&
      messageUpdateKey(toStoredConversationMessage(existing)) !== updateKey;
    const messageEvent = existing
      ? changed
        ? [
            {
              idempotencyKey: `message:${stored.messageId}:update:${updateKey}`,
              createdAtMs: handledAtMs,
              data: {
                type: "message_updated" as const,
                messageId: stored.messageId,
                role: stored.role,
                text: stored.text,
                ...(stored.authorIdentityId
                  ? { authorIdentityId: stored.authorIdentityId }
                  : undefined),
                ...(stored.meta ? { meta: stored.meta } : undefined),
              },
            },
          ]
        : []
      : [
          {
            idempotencyKey: `message:${stored.messageId}`,
            createdAtMs: stored.createdAtMs,
            data: {
              type: "message" as const,
              messageId: stored.messageId,
              role: stored.role,
              text: stored.text,
              ...(stored.authorIdentityId
                ? { authorIdentityId: stored.authorIdentityId }
                : undefined),
              ...(stored.meta ? { meta: stored.meta } : undefined),
            },
          },
        ];
    return [
      ...messageEvent,
      ...(message.meta?.replied === true
        ? [
            {
              idempotencyKey: `message:${stored.messageId}:handled`,
              createdAtMs: handledAtMs,
              data: {
                type: "message_handled" as const,
                messageId: stored.messageId,
              },
            },
          ]
        : []),
    ];
  });
  await eventStore.append(args.conversationId, events);
}
