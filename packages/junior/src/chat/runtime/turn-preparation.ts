import type { Attachment, Message } from "chat";
import type { ThreadMessage } from "@/chat/state/thread";
import { normalizeThreadText } from "@/threads/thread-memory";
import { parseContent } from "@/chat/slack-format/message/content";
import { toThreadMessage } from "@/chat/runtime/thread-message";

const BACKFILL_MESSAGE_LIMIT = 80;

interface BackfilledSlackMessage {
  attachments: Attachment[];
  message: ThreadMessage;
}

export async function fetchSlackThreadBackfill(
  messages: AsyncIterable<Message>,
  resolveMessageActors: (messages: Message[]) => Promise<void>,
): Promise<BackfilledSlackMessage[]> {
  const fetched: Message[] = [];
  try {
    for await (const entry of messages) {
      fetched.push(entry);
      if (fetched.length >= BACKFILL_MESSAGE_LIMIT) {
        break;
      }
    }
  } catch {
    return [];
  }
  const oldestFirst = fetched.reverse();
  await resolveMessageActors(oldestFirst);
  return oldestFirst.flatMap((entry) => {
    const text = normalizeThreadText(parseContent(entry).text);
    return text || entry.attachments.length > 0
      ? [
          {
            attachments: entry.attachments,
            message: toThreadMessage({ entry, text }),
          },
        ]
      : [];
  });
}
