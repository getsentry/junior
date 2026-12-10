/**
 * Find the open Conversations that may cover the same work as a person's
 * first request in a root Conversation, so the agent can point the person to
 * work that someone already does. See `findRelatedWork`.
 */
import type { AppContext } from "@/app/context-types";
import type {
  RelatedWorkConversation,
  UserPromptContext,
  UserPromptContribution,
} from "@sentry/junior-plugin-api";
import {
  isPersonInput,
  isTopLevel,
  turnBehavior,
} from "@/conversations/kind-behavior";
import { ProviderError } from "@/chat/services/provider-error";
import { relatedConversationsContext } from "./prompt-context";
import { findRelatedWork } from "./work";

// Only the first request of a Conversation gets related work. Later Turns
// already know what they work on.
async function isFirstRequest(
  app: Pick<AppContext, "config" | "stores">,
  ctx: UserPromptContext,
  conversationId: string,
): Promise<boolean> {
  const conversation = await app.stores.conversations.get({ conversationId });
  if (
    !conversation ||
    !turnBehavior({
      kind: conversation.kind,
      hasParent: !isTopLevel(conversation),
      personInput: isPersonInput(ctx.source.kind),
    }).relatedConversations
  ) {
    return false;
  }
  const { events } = await app.stores.events.query(conversationId, {
    limit: 1,
    types: ["assistant_message"],
  });
  return events.length === 0;
}

async function rankRelatedConversations(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  ctx: UserPromptContext,
  conversationId: string,
  query: string,
): Promise<RelatedWorkConversation[]> {
  const { conversations, ranking } = await findRelatedWork(app, {
    embedder: ctx.embedder,
    query,
    requesterConversationId: conversationId,
    requesterUserId: async () => (await ctx.users.resolveActor())?.user?.id,
    reranker: ctx.reranker,
  });
  ctx.setSpanAttributes({
    "app.related-conversations.candidate.count": ranking.candidateCount,
  });
  if (ranking.maxScore === undefined) return [];
  ctx.setSpanAttributes({
    "app.related-conversations.injected.count": conversations.length,
    "app.related-conversations.score.max": ranking.maxScore,
  });
  return conversations;
}

/**
 * Return the related Conversations context for a person's first request in
 * a root Conversation, or nothing. The reranker decides relevance, so most
 * requests get none.
 */
export async function findRelatedConversations(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  ctx: UserPromptContext,
): Promise<UserPromptContribution[] | undefined> {
  const query = ctx.text.trim();
  // The text holds only the request of the Turn. A Turn with none, such as
  // an Event or a child agent result, gets no related work.
  if (!query || !ctx.conversationId) return undefined;
  if (!(await isFirstRequest(app, ctx, ctx.conversationId))) return undefined;
  let related: RelatedWorkConversation[];
  try {
    related = await rankRelatedConversations(
      app,
      ctx,
      ctx.conversationId,
      query,
    );
  } catch (error) {
    // A provider message can echo the request or other summaries, so log
    // only its kind. Other failures reach the hook host, which logs them.
    if (!(error instanceof ProviderError)) throw error;
    ctx.log.warn("related_conversations_provider_failed", {
      "error.type": error.kind,
    });
    return undefined;
  }
  if (related.length === 0) return undefined;
  return [relatedConversationsContext({ conversations: related })];
}
