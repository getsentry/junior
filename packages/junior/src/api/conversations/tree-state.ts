import { desc, eq, isNull, or, sql } from "drizzle-orm";
import type { ConversationReportStatus } from "@/api/schema/conversation-status";
import {
  conversationSubtree,
  conversationSubtreeColumns,
} from "@/chat/conversations/sql/subtree";
import { listConversationsWithWatches } from "@/chat/events/store";
import type { JuniorDatabase } from "@/db/db";
import { juniorConversations } from "@/db/schema";

/**
 * The most Conversations of one tree whose Watches a read checks, newest
 * activity first. A tree with more children than this can miss a Watch on
 * an old child.
 */
const WATCH_LOOKUP_LIMIT = 50;

/** The roll-up of one Conversation's tree, and whether its tree watches. */
export type ConversationTreeRead = {
  treeState: ConversationReportStatus;
  watching: boolean;
};

const ROLL_UP_ORDER = ["needs_input", "failed", "working", "idle"] as const;

/**
 * Read the roll-up of each Conversation's tree
 * (`design/conversation-status.md`). An archived child counts for nothing.
 * A root reads its tree from `junior_conversations_root_idx`; only a child
 * walks down by parent.
 */
export async function readConversationTreeStates(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<Map<string, ConversationTreeRead>> {
  if (conversationIds.length === 0) return new Map();
  const scopeId = conversationSubtreeColumns.scopeConversationId;
  const status = juniorConversations.status;
  const rollUp = sql<ConversationReportStatus>`case
    ${sql.join(
      ROLL_UP_ORDER.map(
        (value) => sql`when bool_or(${status} = ${value}) then ${value}`,
      ),
      sql` `,
    )}
    when bool_or(${juniorConversations.conversationId} = ${scopeId} and ${status} = 'stopped') then 'stopped'
    else 'done'
  end`;
  const rows = await db
    .select({
      conversationId: scopeId,
      treeState: rollUp,
      // A stopped Conversation saves its Watch Events and starts no Turn.
      watchable: sql<string[] | null>`(array_agg(${
        juniorConversations.conversationId
      } order by ${desc(juniorConversations.lastActivityAt)}) filter (where ${isNull(
        juniorConversations.stoppedAt,
      )}))[1:${WATCH_LOOKUP_LIMIT}]`,
    })
    .from(juniorConversations)
    .innerJoin(
      conversationSubtree(conversationIds),
      eq(
        conversationSubtreeColumns.conversationId,
        juniorConversations.conversationId,
      ),
    )
    .where(
      or(
        eq(juniorConversations.conversationId, scopeId),
        isNull(juniorConversations.archivedAt),
      ),
    )
    .groupBy(scopeId);
  const watched = await listConversationsWithWatches({
    conversationIds: [...new Set(rows.flatMap((row) => row.watchable ?? []))],
  });
  return new Map(
    rows.map((row) => [
      row.conversationId,
      {
        treeState: row.treeState,
        watching: (row.watchable ?? []).some((id) => watched.has(id)),
      },
    ]),
  );
}
