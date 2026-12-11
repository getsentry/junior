// The behavior that main gives a core Turn, from its Conversation's kind and
// its requester's input. The tools, Guardian review and prompt read it.
import type { Platform, Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { promptPlatform } from "@/chat/agent/prompt";
import {
  isPersonSource,
  treeToolList,
  turnBehavior,
} from "@/conversations/kind-behavior";
import { locationSchema, type Location } from "@/conversations/location";
import { conversationKindFromRow } from "@/conversations/sql/conversation-row";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorConversations } from "@/db/schema";

/**
 * Reads the Turn's Conversation and the behavior that main gives its kind,
 * for the requester's input. A Turn with no inputs gets a runtime Turn's.
 */
export async function readTurnConversation(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "conversationId">,
  requester: { source: Source | undefined },
) {
  const root = alias(juniorConversations, "root");
  const [conversation] = await executor
    .db()
    .select({
      kind: juniorConversations.kind,
      location: juniorConversations.location,
      parentConversationId: juniorConversations.parentConversationId,
      visibility: juniorConversations.visibility,
      rootKind: root.kind,
    })
    .from(juniorConversations)
    .leftJoin(
      root,
      eq(root.conversationId, juniorConversations.rootConversationId),
    )
    .where(eq(juniorConversations.conversationId, turn.conversationId));
  return {
    // Only a root can run before its row exists.
    toolList: treeToolList(
      conversation
        ? conversationKindFromRow({
            kind: conversation.rootKind,
            parentConversationId: null,
          })
        : "thread",
    ),
    location: conversation?.location
      ? locationSchema.parse(conversation.location)
      : undefined,
    parentConversationId: conversation?.parentConversationId ?? undefined,
    visibility: conversation?.visibility ?? undefined,
    behavior: turnBehavior({
      kind: conversation ? conversationKindFromRow(conversation) : "thread",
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
