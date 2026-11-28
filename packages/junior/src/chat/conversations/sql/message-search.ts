import { and, desc, eq, gte, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { topLevelConversation } from "./listed";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  hasMatchingAnnotation,
  resolveAnnotationFilter,
} from "./annotation-filter";
import {
  juniorConversationEvents,
  juniorConversations,
  juniorDestinations,
} from "@/db/schema";
import type {
  ConversationMessageSearchFilters,
  ConversationMessageSearchResult,
  ConversationMessageSearchStore,
} from "../message-search";
import { isPublicConversation } from "@/chat/conversations/sql/privacy";
import { locationFromRow } from "./location";

const EXCERPT_WITHOUT_QUERY_CHARS = 240;

class SqlConversationMessageSearchStore implements ConversationMessageSearchStore {
  private readonly executor: JuniorSqlDatabase;

  constructor(executor: JuniorSqlDatabase) {
    this.executor = executor;
  }

  async search(args: {
    currentConversationId: string;
    filters: ConversationMessageSearchFilters;
    limit: number;
  }): Promise<ConversationMessageSearchResult[]> {
    const db = this.executor.db();
    const query = args.filters.query?.trim() || undefined;
    const text = sql<string>`${juniorConversationEvents.payload}->>'text'`;
    const role = sql<
      ConversationMessageSearchResult["role"]
    >`${juniorConversationEvents.payload}->>'role'`;
    const messageId = sql<string>`${juniorConversationEvents.payload}->>'messageId'`;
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
      eq(juniorConversations.source, "slack"),
      topLevelConversation(),
      isNull(juniorConversations.transcriptPurgedAt),
      ne(juniorConversations.conversationId, args.currentConversationId),
      isPublicConversation(juniorConversations),
      eq(juniorConversationEvents.type, "message"),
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
        gte(juniorConversations.lastActivityAt, new Date(args.filters.afterMs)),
      );
    }
    if (
      args.filters.beforeMs !== undefined &&
      Number.isFinite(args.filters.beforeMs)
    ) {
      conditions.push(
        lt(juniorConversations.lastActivityAt, new Date(args.filters.beforeMs)),
      );
    }
    if (args.filters.annotation) {
      conditions.push(
        hasMatchingAnnotation(
          juniorConversations.conversationId,
          await resolveAnnotationFilter(db, args.filters.annotation),
        ),
      );
    }

    const bestPerConversation = db
      .selectDistinctOn([juniorConversations.conversationId], {
        channelName: juniorDestinations.displayName,
        conversationId: juniorConversations.conversationId,
        destinationId: juniorDestinations.id,
        excerpt: excerpt.as("excerpt"),
        lastActivityAt: juniorConversations.lastActivityAt,
        location: juniorConversations.location,
        messageCreatedAt: juniorConversationEvents.createdAt,
        messageId: messageId.as("message_id"),
        provider: juniorDestinations.provider,
        providerDestinationId: juniorDestinations.providerDestinationId,
        providerTenantId: juniorDestinations.providerTenantId,
        rank: rank.as("rank"),
        role: role.as("role"),
        sessionSource: juniorConversations.sessionSource,
      })
      .from(juniorConversationEvents)
      .innerJoin(
        juniorConversations,
        eq(
          juniorConversations.conversationId,
          juniorConversationEvents.conversationId,
        ),
      )
      .innerJoin(
        juniorDestinations,
        eq(juniorDestinations.id, juniorConversations.destinationId),
      )
      .where(and(...conditions))
      .orderBy(
        juniorConversations.conversationId,
        desc(rank),
        desc(juniorConversationEvents.createdAt),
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
      location: locationFromRow(
        row.location,
        {
          id: row.destinationId,
          provider: row.provider,
          providerDestinationId: row.providerDestinationId,
          providerTenantId: row.providerTenantId,
        },
        row.sessionSource ?? undefined,
      ),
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
export function createSqlConversationMessageSearchStore(
  executor: JuniorSqlDatabase,
): ConversationMessageSearchStore {
  return new SqlConversationMessageSearchStore(executor);
}
