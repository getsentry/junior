import type { ThreadEvent, MessageHistory } from "./history";
import type {
  ThreadAuthor,
  ThreadMessage,
  ThreadMessageMeta,
} from "@/chat/state/thread";

type MessageEvent = ThreadEvent & {
  data: Extract<
    ThreadEvent["data"],
    {
      type: "message" | "message_updated" | "message_handled";
    }
  >;
};

interface ProjectedMessage {
  message: ThreadMessage;
  repliedAtMs?: number;
}

function isMessageEvent(event: ThreadEvent): event is MessageEvent {
  return (
    event.data.type === "message" ||
    event.data.type === "message_updated" ||
    event.data.type === "message_handled"
  );
}

function splitMeta(meta: Record<string, unknown> | undefined): {
  author?: ThreadAuthor;
  meta?: ThreadMessageMeta;
} {
  const rest = { ...(meta ?? {}) };
  const author = rest["author"] as ThreadAuthor | undefined;
  delete rest["author"];
  return {
    ...(author ? { author } : undefined),
    ...(Object.keys(rest).length > 0 ? { meta: rest } : undefined),
  };
}

function missingBaselineError(event: MessageEvent): Error {
  return new Error(
    `Message event ${event.data.type} at seq ${event.seq} references ${event.data.messageId} before message`,
  );
}

/** Reduce a boundary-bearing message-history suffix into destination history. */
export function projectThreadMessages(
  history: Pick<MessageHistory, "events" | "historyFromSeq">,
): ThreadMessage[] {
  const byId = new Map<string, ProjectedMessage>();

  for (const event of history.events) {
    if (!isMessageEvent(event)) continue;
    const data = event.data;
    const current = byId.get(data.messageId);

    if (data.type === "message" || data.type === "message_updated") {
      const message: ThreadMessage = {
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
      byId.set(data.messageId, {
        message: {
          ...message,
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
