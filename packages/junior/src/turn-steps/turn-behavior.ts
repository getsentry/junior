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
import { threadKindOf } from "@/threads/sql/thread-row";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorThreads } from "@/db/schema";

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
      parentConversationId: juniorThreads.parentThreadId,
      visibility: juniorThreads.visibility,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, turn.conversationId));
  return {
    location: conversation?.location
      ? locationSchema.parse(conversation.location)
      : undefined,
    parentConversationId: conversation?.parentConversationId ?? undefined,
    visibility: conversation?.visibility ?? undefined,
    behavior: turnBehavior({
      kind: conversation
        ? threadKindOf(conversation.kind, conversation.parentConversationId)
        : "thread",
      hasParent: Boolean(conversation?.parentConversationId),
      personInput: requester.source ? isPersonSource(requester.source) : false,
    }),
  };
}

export function turnPromptPlatform(
  location: Location | undefined,
  mode: PromptMode,
): Platform {
  if (mode !== "conversation") return promptPlatform({ location }, mode);
  return location?.provider === "slack" ? "slack" : "local";
}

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
