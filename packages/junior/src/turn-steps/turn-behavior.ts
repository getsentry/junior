// The behavior that main gives a core Turn, from its Conversation's kind and
// its requester's input. The tools, Guardian review and prompt read it.
import type { Platform, Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { promptPlatform } from "@/chat/agent/prompt";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { locationSchema, type Location } from "@/chat/conversations/location";
import { conversationKindFromRow } from "@/chat/conversations/sql/conversation-row";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorConversations } from "@/db/schema";
import { isInstructionInput } from "./requester";

/**
 * Reads the Turn's Conversation and the behavior that main gives its kind,
 * for the requester's input. A Turn with no inputs gets a runtime Turn's.
 */
export async function readTurnConversation(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "conversationId">,
  requester: { source: Source | undefined },
) {
  const [conversation] = await executor
    .db()
    .select({
      kind: juniorConversations.kind,
      location: juniorConversations.location,
      parentConversationId: juniorConversations.parentConversationId,
      visibility: juniorConversations.visibility,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, turn.conversationId));
  return {
    location: conversation?.location
      ? locationSchema.parse(conversation.location)
      : undefined,
    parentConversationId: conversation?.parentConversationId ?? undefined,
    visibility: conversation?.visibility ?? undefined,
    behavior: turnBehavior({
      kind: conversation ? conversationKindFromRow(conversation) : "thread",
      hasParent: Boolean(conversation?.parentConversationId),
      personInput: requester.source
        ? isInstructionInput(requester.source)
        : false,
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
