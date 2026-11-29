import type { ConversationEvent, MessageHistory } from "./history";
import type {
  ConversationAuthor,
  ConversationMessage,
  ConversationMessageMeta,
} from "@/chat/state/conversation";

type MessageEvent = ConversationEvent & {
  data: Extract<
    ConversationEvent["data"],
    {
      type: "message" | "message_updated" | "message_handled";
    }
  >;
};

interface ProjectedMessage {
  message: ConversationMessage;
  repliedAtMs?: number;
}

function isMessageEvent(event: ConversationEvent): event is MessageEvent {
  return (
    event.data.type === "message" ||
    event.data.type === "message_updated" ||
    event.data.type === "message_handled"
  );
}

function splitMeta(meta: Record<string, unknown> | undefined): {
  author?: ConversationAuthor;
  meta?: ConversationMessageMeta;
} {
  const rest = { ...(meta ?? {}) };
  const author = rest["author"] as ConversationAuthor | undefined;
  delete rest["author"];
  return {
    ...(author ? { author } : undefined),
    ...(Object.keys(rest).length > 0 ? { meta: rest } : undefined),
  };
}

// Sender facts are set once, when the message is first saved. A writer that
// predates one, or a stale snapshot, can save an edit without it, so an edit
// keeps the value that an earlier event stored.
const WRITE_ONCE_META_KEYS = [
  "eventType",
  "fromParentAgent",
  "turnId",
] as const;

function keepWriteOnceMeta(
  previous: ConversationMessageMeta | undefined,
  next: ConversationMessageMeta | undefined,
): ConversationMessageMeta | undefined {
  const kept: Record<string, unknown> = {};
  for (const key of WRITE_ONCE_META_KEYS) {
    if (previous?.[key] !== undefined && next?.[key] === undefined) {
      kept[key] = previous[key];
    }
  }
  return Object.keys(kept).length > 0 ? { ...next, ...kept } : next;
}

function missingBaselineError(event: MessageEvent): Error {
  return new Error(
    `Message event ${event.data.type} at seq ${event.seq} references ${event.data.messageId} before message`,
  );
}

/** Reduce a boundary-bearing message-history suffix into destination history. */
export function projectConversationMessages(
  history: Pick<MessageHistory, "events" | "historyFromSeq">,
): ConversationMessage[] {
  const byId = new Map<string, ProjectedMessage>();

  for (const event of history.events) {
    if (!isMessageEvent(event)) continue;
    const data = event.data;
    const current = byId.get(data.messageId);

    if (data.type === "message" || data.type === "message_updated") {
      const message: ConversationMessage = {
        id: data.messageId,
        role: data.role,
        text: data.text,
        createdAtMs: event.createdAtMs,
        ...(data.authorIdentityId
          ? { authorIdentityId: data.authorIdentityId }
          : undefined),
        ...splitMeta(data.meta),
      };
      if (data.type === "message" && current)
        throw new Error(
          `Duplicate message event for ${data.messageId} at seq ${event.seq}`,
        );
      if (data.type === "message_updated" && !current) {
        if (history.historyFromSeq > 0) continue;
        throw missingBaselineError(event);
      }
      const meta = keepWriteOnceMeta(current?.message.meta, message.meta);
      byId.set(data.messageId, {
        message: {
          ...message,
          ...(meta ? { meta } : undefined),
          createdAtMs: current?.message.createdAtMs ?? message.createdAtMs,
          // An edit keeps the seq of the first save, so it is not new again.
          seq: current?.message.seq ?? event.seq,
        },
        ...(current?.repliedAtMs === undefined
          ? undefined
          : { repliedAtMs: current.repliedAtMs }),
      });
      continue;
    }

    if (!current) {
      if (history.historyFromSeq > 0) continue;
      throw missingBaselineError(event);
    }
    current.repliedAtMs ??= event.createdAtMs;
  }

  return [...byId.values()].map(({ message, repliedAtMs }) => {
    if (repliedAtMs === undefined) return message;
    return {
      ...message,
      meta: { ...(message.meta ?? {}), replied: true },
    };
  });
}
