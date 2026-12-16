import type { ThreadOutline } from "@sentry/junior/api/schema";
import { displayPlainText } from "../display-text/plainText";
import type { TranscriptViewMessage } from "../types";

export type ThreadOutlineAuthor = Pick<
  TranscriptViewMessage,
  "actorIdentity" | "actorIdentityId" | "fromParentAgent"
>;

export type ThreadOutlineItem = {
  author: ThreadOutlineAuthor;
  seq: number;
  timestamp?: number;
  title: string;
  reply?: string;
};

export function threadOutlineItems(
  messages: readonly TranscriptViewMessage[],
): ThreadOutlineItem[] {
  const items: ThreadOutlineItem[] = [];
  for (const message of messages) {
    if (message.pending) continue;
    const text = displayPlainText(messageText(message), message.mentions);
    if (!text) continue;
    if (message.role === "user" && !message.eventType && !message.context) {
      items.push({
        author: outlineAuthor(message),
        seq: message.sourceSeq,
        title: text,
        ...(message.timestamp === undefined
          ? undefined
          : { timestamp: message.timestamp }),
      });
    } else if (message.role === "assistant" && items.length > 0) {
      items.at(-1)!.reply = text;
    }
  }
  return items;
}

export function mergeThreadOutlineItems(
  outline: ThreadOutline | undefined,
  loaded: readonly ThreadOutlineItem[],
): ThreadOutlineItem[] {
  if (!outline?.items.length) return [...loaded];
  const bySeq = new Map<number, ThreadOutlineItem>();
  for (const item of outline.items) {
    const title = displayPlainText(item.text, item.mentions);
    if (!title) continue;
    const reply = item.reply && displayPlainText(item.reply, item.mentions);
    bySeq.set(item.seq, {
      author: outlineAuthor(item),
      seq: item.seq,
      timestamp: Date.parse(item.createdAt),
      title,
      ...(reply ? { reply } : undefined),
    });
  }
  for (const item of loaded) {
    const reply = item.reply ?? bySeq.get(item.seq)?.reply;
    bySeq.set(item.seq, reply ? { ...item, reply } : item);
  }
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

function outlineAuthor(source: ThreadOutlineAuthor): ThreadOutlineAuthor {
  return {
    ...(source.actorIdentity
      ? { actorIdentity: source.actorIdentity }
      : undefined),
    ...(source.actorIdentityId
      ? { actorIdentityId: source.actorIdentityId }
      : undefined),
    ...(source.fromParentAgent
      ? { fromParentAgent: source.fromParentAgent }
      : undefined),
  };
}

function messageText(message: TranscriptViewMessage): string {
  return message.parts
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("\n");
}

export function outlineItemAtSeq(
  items: readonly ThreadOutlineItem[],
  rowSeq: number,
): ThreadOutlineItem | undefined {
  let found: ThreadOutlineItem | undefined;
  for (const item of items) {
    if (item.seq > rowSeq) break;
    found = item;
  }
  return found;
}
