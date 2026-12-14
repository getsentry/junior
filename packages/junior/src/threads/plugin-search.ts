import type { AppContext } from "@/app/context-types";
import type {
  PluginThreadMatch,
  PluginThreadToolContext,
  PluginEmbedder,
  PluginReranker,
} from "@sentry/junior-plugin-api";
import { findRelatedWork } from "@/chat/related-threads/work";
import { logWarn } from "@/chat/logging";
import { ProviderError } from "@/chat/services/provider-error";
import {
  searchThreads,
  type ThreadSearch,
  type ThreadSearchResult,
} from "@/threads/search";
import { pluginSubjectKind } from "@/inbox/subjects";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;

function toMatch(match: ThreadSearchResult): PluginThreadMatch {
  return {
    threadId: match.conversationId,
    ...(match.rootConversationId !== match.conversationId
      ? { rootThreadId: match.rootConversationId }
      : undefined),
    status: match.status,
    ...(match.summary ? { summary: match.summary } : undefined),
    ...(match.title ? { title: match.title } : undefined),
    updatedAt: new Date(match.updatedAtMs).toISOString(),
  };
}

export function createPluginThreads(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  conversationId: string,
  plugin: string,
  related: {
    embedder: PluginEmbedder;
    requesterUserId: () => Promise<string | undefined>;
    reranker: PluginReranker;
  },
): PluginThreadToolContext {
  return {
    async findRelated(input) {
      try {
        const { conversations } = await findRelatedWork(app, {
          ...related,
          query: input.query,
          ...(input.repository ? { repository: input.repository } : undefined),
          requesterConversationId: conversationId,
        });
        return conversations;
      } catch (error) {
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
      const search: ThreadSearch = {
        annotation: {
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
      const find = async (filters: Partial<ThreadSearch>) =>
        await searchThreads(app, app.sql.db(), {
          requesterConversationId: conversationId,
          search: { ...search, ...filters },
        });
      const [working, newest] = await Promise.all([
        find({ statuses: ["working"] }),
        find({}),
      ]);
      const seen = new Set(working.map((match) => match.conversationId));
      const matches = [
        ...working,
        ...newest.filter((match) => !seen.has(match.conversationId)),
      ].slice(0, limit);
      return matches.map(toMatch);
    },
  };
}
