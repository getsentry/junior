// The behavior that main gives a core Turn, from its Conversation's kind and
// its requester's input. The tools, Guardian review and prompt read it.
import type {
  Platform,
  SlackLocation,
  Source,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { promptPlatform } from "@/chat/agent/prompt";
import {
  loadForkSource,
  turnPrompt,
  type TurnPrompt,
} from "@/threads/fork-prompt";
import {
  isPersonSource,
  turnBehavior,
  type TurnBehavior,
} from "@/threads/kind-behavior";
import { locationSchema, type Location } from "@/threads/location";
import { threadKindFromRow } from "@/threads/sql/thread-row";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorThreads } from "@/db/schema";

/**
 * Reads the Turn's Conversation and the behavior that main gives its kind,
 * for the requester's input. A Turn with no inputs gets a runtime Turn's.
 */
export async function readTurnThread(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "conversationId">,
  requester: { source: Source | undefined },
) {
  const [conversation] = await executor
    .db()
    .select({
      kind: juniorThreads.kind,
      location: juniorThreads.location,
      parentConversationId: juniorThreads.parentConversationId,
      visibility: juniorThreads.visibility,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, turn.conversationId));
  return {
    location: conversation?.location
      ? locationSchema.parse(conversation.location)
      : undefined,
    parentConversationId: conversation?.parentConversationId ?? undefined,
    visibility: conversation?.visibility ?? undefined,
    behavior: turnBehavior({
      kind: conversation ? threadKindFromRow(conversation) : "thread",
      hasParent: Boolean(conversation?.parentConversationId),
      // As on main, only a person's Source is a person's input. The local
      // CLI's text is an instruction, but its Turn is a runtime Turn's.
      personInput: requester.source ? isPersonSource(requester.source) : false,
    }),
  };
}

/**
 * Picks the platform of a Turn's system prompt. Main's rule picks it for the
 * modes that keep one system prompt per Conversation. A `conversation` Turn
 * replies to its Location, so its Location picks it.
 */
export function turnPromptPlatform(
  location: Location | undefined,
  mode: PromptMode,
): Platform {
  if (mode !== "conversation") return promptPlatform({ location }, mode);
  return location?.provider === "slack" ? "slack" : "local";
}

/**
 * Reads the system prompt of a Turn: a fork's source's, or its own. Returns
 * the platform of that system prompt and the fork's Slack source Location.
 */
export async function readTurnPrompt(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "conversationId">,
  thread: { location: Location | undefined; behavior: TurnBehavior },
): Promise<{
  prompt: TurnPrompt;
  platform: Platform;
  forkSlackLocation: SlackLocation | undefined;
}> {
  const fork = await loadForkSource(executor, turn.conversationId);
  const prompt = turnPrompt(thread.behavior, fork);
  return {
    prompt,
    platform:
      prompt.platform ?? turnPromptPlatform(thread.location, prompt.promptMode),
    forkSlackLocation: fork?.slackLocation,
  };
}
