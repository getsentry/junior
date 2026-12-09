import type { AppContext } from "@/app/context-types";
import type {
  PluginConversationMatch,
  PluginConversationToolContext,
  PluginEmbedder,
  PluginReranker,
} from "@sentry/junior-plugin-api";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
import { rankRelatedWork } from "@/chat/related-conversations/rank";
import { logWarn } from "@/chat/logging";
import { ProviderError } from "@/chat/services/provider-error";
import {
  searchConversations,
  type ConversationSearch,
  type ConversationSearchResult,
} from "@/conversations/search";
import { pluginSubjectKind } from "@/inbox/subjects";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;

function toMatch(
  app: Pick<AppContext, "config">,
  match: ConversationSearchResult,
): PluginConversationMatch {
  const url = getDashboardConversationLink(app, match.conversationId);
  return {
    conversationId: match.conversationId,
    // Only a child agent has a different root.
    ...(match.rootConversationId !== match.conversationId
      ? { rootConversationId: match.rootConversationId }
      : undefined),
    status: match.status,
    ...(match.summary ? { summary: match.summary } : undefined),
    ...(match.title ? { title: match.title } : undefined),
    updatedAt: new Date(match.updatedAtMs).toISOString(),
    ...(url ? { url } : undefined),
  };
}

/**
 * Let a plugin tool find other Conversations by the subject of an object of
 * the plugin, or by the meaning of a text. The current Conversation is the
 * requester, so the access rules of `searchConversations` apply and its own
 * tree is never a result.
 */
export function createPluginConversations(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  conversationId: string,
  plugin: string,
  models: { embedder: PluginEmbedder; reranker: PluginReranker },
): PluginConversationToolContext {
  return {
    async findRelated(input) {
      try {
        const { results } = await rankRelatedWork(app, {
          ...models,
          query: input.query,
          requesterConversationId: conversationId,
        });
        return results.map((match) => toMatch(app, match));
      } catch (error) {
        // A provider message can echo the query or other summaries, so log
        // only its kind.
        if (!(error instanceof ProviderError)) throw error;
        logWarn("plugin.conversations.find_related.provider_failed", {
          "app.plugin.name": plugin,
          "error.type": error.kind,
        });
        return [];
      }
    },
    async search(input) {
      const limit = Math.min(input.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
      // A root is not listed for the Annotation of its child agent, so its
      // status does not stand for the child's work.
      const search: ConversationSearch = {
        annotation: {
          // A card from a pasted link can lack the provider id, so it has
          // only its link.
          references: input.url ? [input.url.toLowerCase()] : [],
          subjects: [
            {
              id: input.subject.id,
              kind: pluginSubjectKind(plugin, input.subject.kind),
            },
          ],
        },
        annotationOnSelf: true,
        includeArchived: false,
        limit,
        rootsOnly: false,
      };
      const find = async (filters: Partial<ConversationSearch>) =>
        await searchConversations(app, app.sql.db(), {
          requesterConversationId: conversationId,
          search: { ...search, ...filters },
        });
      // Working Conversations first, so newer idle ones cannot push them
      // past the limit.
      const [working, newest] = await Promise.all([
        find({ statuses: ["working"] }),
        find({}),
      ]);
      const seen = new Set(working.map((match) => match.conversationId));
      const matches = [
        ...working,
        ...newest.filter((match) => !seen.has(match.conversationId)),
      ].slice(0, limit);
      return matches.map((match) => toMatch(app, match));
    },
  };
}
