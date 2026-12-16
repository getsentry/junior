import type { Platform, Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { promptPlatform } from "@/chat/agent/prompt";
import { isPersonSource, turnBehavior } from "@/threads/kind-behavior";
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
      spaceId: juniorThreads.spaceId,
      parentConversationId: juniorThreads.parentThreadId,
      visibility: juniorThreads.visibility,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, turn.conversationId));
  return {
    spaceId: conversation?.spaceId ?? undefined,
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
