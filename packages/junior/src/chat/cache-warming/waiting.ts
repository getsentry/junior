import type { AppContext } from "@/app/context-types";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import { listChildAgents } from "@/chat/child-agents/list";
import { listWatches, type Watch } from "@/chat/events/store";
import type { WaitingOn } from "./model";
import { ASK_TOOL_NAMES } from "@/inbox/request";

export function earliestTimerDueIdleMs(
  watches: Watch[],
  sinceMs: number,
  maxDueIdleMs: number,
): number | undefined {
  const dueIdleMs =
    Math.min(...watches.map((watch) => watch.firesAtMs ?? Infinity)) - sinceMs;
  return dueIdleMs <= maxDueIdleMs ? dueIdleMs : undefined;
}

function askedInboxItem(
  messages: Context["messages"],
  final: AssistantMessage,
): boolean {
  for (const message of [final, ...[...messages].reverse()]) {
    if (message.role === "user") return false;
    if (
      message.role === "assistant" &&
      message.content.some(
        (part) => part.type === "toolCall" && ASK_TOOL_NAMES.has(part.name),
      )
    ) {
      return true;
    }
  }
  return false;
}

export async function readPendingWork(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
  messages: Context["messages"],
  final: AssistantMessage,
  idleNeedsPendingWork: boolean,
): Promise<{ watches: Watch[]; waitingOn?: WaitingOn }> {
  const [watches, children] = await Promise.all([
    listWatches(app, { conversationId }),
    listChildAgents(app, conversationId),
  ]);
  if (children.some((child) => child.running)) {
    return { watches, waitingOn: "child" };
  }
  if (idleNeedsPendingWork) {
    return watches.length > 0 ? { watches, waitingOn: "watch" } : { watches };
  }
  return askedInboxItem(messages, final)
    ? { watches, waitingOn: "review" }
    : { watches };
}
