import type { AppContext } from "@/app/context-types";
import { createHash } from "node:crypto";
import { scheduleThreadTitle } from "@/chat/services/thread-title";
import { projectThreadMessages } from "./message-projection";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";
import type { ThreadEventStore } from "./history";

export type ThreadMessageRole = "user" | "assistant" | "system";

export interface NewThreadMessage {
  messageId: string;
  role: ThreadMessageRole;
  text: string;
  authorIdentityId?: string;
  meta?: Record<string, unknown>;
  createdAtMs: number;
}

export function toStoredThreadMessage(
  message: ThreadMessage,
): NewThreadMessage {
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

function messageUpdateKey(message: NewThreadMessage): string {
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

export async function hydrateThreadMessages(
  app: Pick<AppContext, "stores">,
  args: {
    conversation: ThreadState;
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
  args.conversation.messages = projectThreadMessages(history);
}

export async function persistThreadMessageWindow(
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
        compactions: [],
      },
      createdAtMs: Date.now(),
    },
  ]);
}

export async function persistThreadMessages(
  app: Pick<
    AppContext,
    | "attachmentStorage"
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
    conversation: ThreadState;
    conversationId: string | undefined;
    repliedAtMs?: number;
  },
): Promise<void> {
  if (!args.conversationId || args.conversation.messages.length === 0) return;

  await appendThreadMessages(app.stores.events, {
    ...args,
    conversationId: args.conversationId,
  });
  scheduleThreadTitle(app, {
    conversation: args.conversation,
    conversationId: args.conversationId,
  });
}

export async function appendThreadMessages(
  eventStore: ThreadEventStore,
  args: {
    conversation: ThreadState;
    conversationId: string;
    repliedAtMs?: number;
  },
): Promise<void> {
  if (args.conversation.messages.length === 0) return;

  const history = await eventStore.loadMessageHistory(args.conversationId);
  const existingMessages = new Map(
    projectThreadMessages(history).map((message) => [message.id, message]),
  );
  const handledAtMs = args.repliedAtMs ?? Date.now();
  const events = args.conversation.messages.flatMap((message) => {
    const stored = toStoredThreadMessage(message);
    const existing = existingMessages.get(stored.messageId);
    const updateKey = messageUpdateKey(stored);
    const changed =
      existing !== undefined &&
      messageUpdateKey(toStoredThreadMessage(existing)) !== updateKey;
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
