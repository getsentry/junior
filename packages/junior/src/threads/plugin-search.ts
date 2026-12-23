import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type {
  PluginThreadMatch,
  PluginThreadToolContext,
  PluginEmbedder,
  PluginReranker,
} from "@sentry/junior-plugin-api";
import { findRelatedWork } from "@/chat/related-threads/work";
import { logWarn } from "@/chat/logging";
import { ProviderError } from "@/chat/pi/provider-error";
import {
  searchThreads,
  type ThreadSearch,
  type ThreadSearchResult,
} from "@/threads/search";
import { pluginSubjectKind } from "@/db/subject";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;

function toMatch(match: ThreadSearchResult): PluginThreadMatch {
  return {
    threadId: match.threadId,
    ...(match.rootThreadId !== match.threadId
      ? { rootThreadId: match.rootThreadId }
      : undefined),
    status: match.status,
    ...(match.summary ? { summary: match.summary } : undefined),
    ...(match.title ? { title: match.title } : undefined),
    updatedAt: new Date(match.updatedAtMs).toISOString(),
  };
}

export function createPluginThreads(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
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
          requesterThreadId: threadId,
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
          requesterThreadId: threadId,
          search: { ...search, ...filters },
        });
      const [working, newest] = await Promise.all([
        find({ statuses: ["working"] }),
        find({}),
      ]);
      const seen = new Set(working.map((match) => match.threadId));
      const matches = [
        ...working,
        ...newest.filter((match) => !seen.has(match.threadId)),
      ].slice(0, limit);
      return matches.map(toMatch);
    },
  };
}
