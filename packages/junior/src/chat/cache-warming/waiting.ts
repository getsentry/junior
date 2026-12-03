/**
 * What an idle period waits for besides a person: a timer, a child agent, a
 * Inbox item, or another Watch. Junior reads it once, when an idle period
 * starts, not on each warmup.
 */
import type { AppContext } from "@/app/context-types";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import { listChildAgents } from "@/chat/child-agents/list";
import { listWatches, type Watch } from "@/chat/events/store";
import type { WaitingOn } from "./model";
import { ASK_TOOL_NAMES } from "@/chat/inbox-items/request";

/**
 * Idle time at which the earliest timer Watch of the Conversation is due,
 * when it is due by `maxDueIdleMs` (`timerFloorMaxDueIdleMs`). A later timer
 * changes nothing, so the idle period warms as without a timer.
 */
export function earliestTimerDueIdleMs(
  watches: Watch[],
  sinceMs: number,
  maxDueIdleMs: number,
): number | undefined {
  const dueIdleMs =
    Math.min(...watches.map((watch) => watch.firesAtMs ?? Infinity)) - sinceMs;
  return dueIdleMs <= maxDueIdleMs ? dueIdleMs : undefined;
}

// Whether the Turn called `askUserQuestion` after its last user message. A
// message that steers the Turn is a user message too, so only the calls
// after it count. Calls inside `codemode` or `executeTool` do not count.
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

/**
 * The active Watches of the Conversation, and what else its idle period
 * waits on. Watches include timers and the event Watches that tools such as
 * `createPullRequest` add. A child agent that still runs comes first: its
 * result starts a Turn without a person. When `idleNeedsPendingWork`, as in
 * an Automation run, only a child agent or a Watch can start a later Turn, so
 * an Inbox item does not count.
 */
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
