import {
  THREAD_OUTLINE_TEXT_LENGTH,
  type ThreadOutline,
} from "@sentry/junior/api/schema";
import { readMockThreadAllEvents } from "./fixtures";

/**
 * List the person messages of a mock Conversation with their replies, like
 * the outline API.
 */
export function readMockThreadOutline(
  conversationId: string,
): ThreadOutline | undefined {
  const page = readMockThreadAllEvents(conversationId);
  if (!page) return undefined;
  if (page.eventHistory.status !== "available") return { items: [] };
  const items: ThreadOutline["items"] = [];
  for (const { createdAt, data, mentions, seq } of page.events) {
    if (data.type !== "message") continue;
    const text = data.text?.slice(0, THREAD_OUTLINE_TEXT_LENGTH).trim();
    if (!text) continue;
    if (data.role === "assistant") {
      if (items.length > 0) items.at(-1)!.reply = text;
    } else if (
      data.role === "user" &&
      data.eventType === undefined &&
      data.explicitMention !== false
    ) {
      items.push({
        createdAt,
        seq,
        text,
        ...(data.actorIdentityId
          ? { actorIdentityId: data.actorIdentityId }
          : undefined),
        ...(data.fromParentAgent
          ? { fromParentAgent: data.fromParentAgent }
          : undefined),
        ...(mentions ? { mentions } : undefined),
      });
    }
  }
  return { items };
}
