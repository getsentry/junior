import type { BotConfig } from "@/chat/config";
import type { Message } from "chat";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import { parseContent } from "@/chat/slack/message/content";
import type {
  PrepareTurnStateInput,
  TurnContext,
} from "@/chat/runtime/turn-input";
import { toThreadMessage } from "@/chat/runtime/thread-message";

const BACKFILL_MESSAGE_LIMIT = 80;

export interface PrepareTurnStateDeps {
  hydrateThreadVisionContext: (
    thread: ThreadState,
    context: TurnContext & { threadTs?: string | undefined },
  ) => Promise<void>;
  resolveBackfillMessageActors: (
    messages: Message[],
    destination: PrepareTurnStateInput["destination"],
  ) => Promise<void>;
  bot: Pick<
    BotConfig,
    "contextWindowTokens" | "fastModelId" | "name" | "visionModelId"
  >;
}

function getBackfillText(entry: Message): string | undefined {
  const text = normalizeThreadText(parseContent(entry).text);
  return text || undefined;
}

export async function fetchSlackThreadBackfill(
  messages: AsyncIterable<Message>,
  resolveMessageActors: (messages: Message[]) => Promise<void>,
): Promise<ThreadMessage[]> {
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
    const text = getBackfillText(entry);
    return text ? [toThreadMessage({ entry, text })] : [];
  });
}
