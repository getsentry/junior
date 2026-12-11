import { and, desc, eq, gte, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { topLevelThread } from "./listed";
import type { JuniorSqlDatabase } from "@/db/db";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import {
  hasMatchingAnnotation,
  resolveAnnotationFilter,
} from "./annotation-filter";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorDestinations,
} from "@/db/schema";
import type {
  ThreadMessageSearchFilters,
  ThreadMessageSearchResult,
  ThreadMessageSearchStore,
} from "../message-search";
import { isPublicThread } from "@/threads/sql/privacy";

const EXCERPT_WITHOUT_QUERY_CHARS = 240;

class SqlThreadMessageSearchStore implements ThreadMessageSearchStore {
  private readonly executor: JuniorSqlDatabase;
  private readonly plugins: readonly PluginRegistration[];

  constructor(
    executor: JuniorSqlDatabase,
    plugins: readonly PluginRegistration[],
  ) {
    this.executor = executor;
    this.plugins = plugins;
  }

  async search(args: {
    currentConversationId: string;
    filters: ThreadMessageSearchFilters;
    limit: number;
  }): Promise<ThreadMessageSearchResult[]> {
    const db = this.executor.db();
    const query = args.filters.query?.trim() || undefined;
    const text = sql<string>`${juniorThreadEvents.payload}->>'text'`;
    const role = sql<
      ThreadMessageSearchResult["role"]
    >`${juniorThreadEvents.payload}->>'role'`;
    const messageId = sql<string>`${juniorThreadEvents.payload}->>'messageId'`;
    const tsquery = query
      ? sql`websearch_to_tsquery('english', ${query})`
      : undefined;
    const rank = tsquery
      ? sql<number>`ts_rank_cd(to_tsvector('english', ${text}), ${tsquery})`
      : sql<number>`1`;
    const excerpt = tsquery
      ? sql<string>`ts_headline('english', ${text}, ${tsquery}, 'MaxFragments=2, MinWords=8, MaxWords=40, FragmentDelimiter=" … ", StartSel=**, StopSel=**')`
      : sql<string>`left(${text}, ${EXCERPT_WITHOUT_QUERY_CHARS})`;

    // Results are Slack threads, so the Slack tool can describe each match.
    const conditions: SQL[] = [
      eq(juniorThreads.source, "slack"),
      topLevelThread(),
      isNull(juniorThreads.transcriptPurgedAt),
      ne(juniorThreads.conversationId, args.currentConversationId),
      isPublicThread(juniorThreads),
      eq(juniorThreadEvents.type, "message"),
      sql`${role} in ('user', 'assistant')`,
    ];

    if (tsquery) {
      conditions.push(sql`to_tsvector('english', ${text}) @@ ${tsquery}`);
    }
    if (args.filters.channelId) {
      conditions.push(
        eq(juniorDestinations.providerDestinationId, args.filters.channelId),
      );
    }
    if (
      args.filters.afterMs !== undefined &&
      Number.isFinite(args.filters.afterMs)
    ) {
      conditions.push(
        gte(juniorThreads.lastActivityAt, new Date(args.filters.afterMs)),
      );
    }
    if (
      args.filters.beforeMs !== undefined &&
      Number.isFinite(args.filters.beforeMs)
    ) {
      conditions.push(
        lt(juniorThreads.lastActivityAt, new Date(args.filters.beforeMs)),
      );
    }
    if (args.filters.annotation) {
      conditions.push(
        hasMatchingAnnotation(
          juniorThreads.conversationId,
          await resolveAnnotationFilter(
            db,
            args.filters.annotation,
            this.plugins,
          ),
        ),
      );
    }

    const bestPerConversation = db
      .selectDistinctOn([juniorThreads.conversationId], {
        channelName: juniorDestinations.displayName,
        conversationId: juniorThreads.conversationId,
        excerpt: excerpt.as("excerpt"),
        lastActivityAt: juniorThreads.lastActivityAt,
        messageCreatedAt: juniorThreadEvents.createdAt,
        messageId: messageId.as("message_id"),
        providerDestinationId: juniorDestinations.providerDestinationId,
        rank: rank.as("rank"),
        role: role.as("role"),
      })
      .from(juniorThreadEvents)
      .innerJoin(
        juniorThreads,
        eq(juniorThreads.conversationId, juniorThreadEvents.conversationId),
      )
      .innerJoin(
        juniorDestinations,
        eq(juniorDestinations.id, juniorThreads.destinationId),
      )
      .where(and(...conditions))
      .orderBy(
        juniorThreads.conversationId,
        desc(rank),
        desc(juniorThreadEvents.createdAt),
      )
      .as("best_conversation_matches");

    const rows = await db
      .select()
      .from(bestPerConversation)
      .orderBy(
        desc(bestPerConversation.rank),
        desc(bestPerConversation.lastActivityAt),
        desc(bestPerConversation.messageCreatedAt),
      )
      .limit(args.limit);

    return rows.map((row) => ({
      conversationId: row.conversationId,
      excerpt: row.excerpt,
      messageCreatedAtMs: row.messageCreatedAt.getTime(),
      messageId: row.messageId,
      providerDestinationId: row.providerDestinationId,
      role: row.role,
      ...(row.channelName ? { channelName: row.channelName } : undefined),
    }));
  }
}

/** Create a SQL-backed public workspace message search store. */
export function createSqlThreadMessageSearchStore(
  executor: JuniorSqlDatabase,
  plugins: readonly PluginRegistration[],
): ThreadMessageSearchStore {
  return new SqlThreadMessageSearchStore(executor, plugins);
}
