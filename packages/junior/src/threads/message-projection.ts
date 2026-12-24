import type { ThreadEvent, MessageHistory } from "./history";
import type { ThreadMessage } from "@/threads/thread-state";
import type { ThreadAuthor, ThreadMessageMeta } from "./message-meta";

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

const LEGACY_REPLY_MESSAGE_ID = /^(.+):assistant:(?:\d{1,9}|failure)$/;

function legacyAnsweredTurnId(event: MessageEvent): string | undefined {
  if (event.data.type !== "message" || event.turnId) return undefined;
  return LEGACY_REPLY_MESSAGE_ID.exec(event.data.messageId)?.[1];
}

export function projectThreadMessages(
  history: Pick<MessageHistory, "events" | "historyFromSeq">,
): ThreadMessage[] {
  const byId = new Map<string, ProjectedMessage>();
  const turnInputs = new Map<string, readonly string[]>();
  const answeredTurns = new Set<string>();

  for (const event of history.events) {
    if (event.data.type === "turn_started") {
      turnInputs.set(event.data.turnId, event.data.inputMessageIds);
      continue;
    }
    if (event.data.type === "turn_completed") {
      if (event.data.outcome !== "cancelled") {
        answeredTurns.add(event.data.turnId);
      }
      continue;
    }
    if (!isMessageEvent(event)) continue;
    const legacyTurnId = legacyAnsweredTurnId(event);
    if (legacyTurnId) answeredTurns.add(legacyTurnId);
    const data = event.data;
    const current = byId.get(data.messageId);

    if (data.type === "message" || data.type === "message_updated") {
      const noticeKind = data.noticeKind ?? current?.message.noticeKind;
      const message: ThreadMessage = {
        id: data.messageId,
        role: data.role,
        text: data.text,
        createdAtMs: event.createdAtMs,
        ...(data.authorIdentityId
          ? { authorIdentityId: data.authorIdentityId }
          : undefined),
        ...(noticeKind ? { noticeKind } : undefined),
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

  const answeredInputs = new Set(
    [...answeredTurns].flatMap((turnId) => turnInputs.get(turnId) ?? []),
  );
  return [...byId.values()].map(({ message, repliedAtMs }) => {
    if (repliedAtMs === undefined && !answeredInputs.has(message.id)) {
      return message;
    }
    return {
      ...message,
      meta: { ...(message.meta ?? {}), replied: true },
    };
  });
}
