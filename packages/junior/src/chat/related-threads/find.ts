import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type {
  RelatedWorkThread,
  UserPromptContext,
  UserPromptContribution,
} from "@sentry/junior-plugin-api";
import {
  isPersonInput,
  isTopLevel,
  turnBehavior,
} from "@/threads/kind-behavior";
import { ProviderError } from "@/chat/pi/provider-error";
import { relatedThreadsContext } from "./prompt-context";
import { findRelatedWork } from "./work";

async function isFirstRequest(
  app: Pick<BaseContext, "config"> & Pick<ThreadsContext, "stores">,
  ctx: UserPromptContext,
  threadId: string,
): Promise<boolean> {
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (
    !thread ||
    !turnBehavior({
      kind: thread.kind,
      hasParent: !isTopLevel(thread),
      personInput: isPersonInput(ctx.source.kind),
    }).relatedThreads
  ) {
    return false;
  }
  const { events } = await app.stores.events.query(threadId, {
    limit: 1,
    types: ["assistant_message"],
  });
  return events.length === 0;
}

async function rankRelatedThreads(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  ctx: UserPromptContext,
  threadId: string,
  query: string,
): Promise<RelatedWorkThread[]> {
  const { conversations, ranking } = await findRelatedWork(app, {
    embedder: ctx.embedder,
    query,
    requesterThreadId: threadId,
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

export async function findRelatedThreads(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  ctx: UserPromptContext,
): Promise<UserPromptContribution[] | undefined> {
  const query = ctx.text.trim();
  if (!query || !ctx.threadId) return undefined;
  if (!(await isFirstRequest(app, ctx, ctx.threadId))) return undefined;
  let related: RelatedWorkThread[];
  try {
    related = await rankRelatedThreads(app, ctx, ctx.threadId, query);
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    ctx.log.warn("related_conversations_provider_failed", {
      "error.type": error.kind,
    });
    return undefined;
  }
  if (related.length === 0) return undefined;
  return [relatedThreadsContext({ conversations: related })];
}
