import type { AppContext } from "@/app/context-types";
import { and, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { ConversationReportStatus } from "@/api/schema/conversation-status";
import {
  conversationSubtree,
  conversationSubtreeColumns,
  isEmptySubtreeScope,
  type ConversationSubtreeScope,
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
// A stopped Conversation saves its Watch Events and starts no Turn.
const watchable = sql<string[] | null>`(array_agg(${
  juniorConversations.conversationId
} order by ${desc(juniorConversations.lastActivityAt)}) filter (where ${isNull(
  juniorConversations.stoppedAt,
)}))[1:${WATCH_LOOKUP_LIMIT}]`;

/**
 * One row for each Conversation's tree, with `columns` grouped over it. An
 * archived child counts for nothing. A root reads its tree from
 * `junior_conversations_root_idx`; only a child walks down by parent.
 */
function treeRows<T extends Record<string, SQL>>(
  db: JuniorDatabase,
  scope: ConversationSubtreeScope,
  columns: T,
) {
  return db
    .select({ conversationId: scopeId, ...columns })
    .from(juniorConversations)
    .innerJoin(
      conversationSubtree(scope),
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
}

/**
 * Read the roll-up of each Conversation's tree
 * (`design/conversation-status.md`).
 */
export async function readConversationRollUps(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<Map<string, ConversationReportStatus>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await treeRows(db, conversationIds, { treeState: rollUp });
  return new Map(rows.map((row) => [row.conversationId, row.treeState]));
}

/**
 * Match the roots whose roll-up asks for a person, `needs_input` or
 * `failed`, as the feed's status dot shows it. It reads stored statuses
 * through `junior_conversations_needs_person_idx`, not the Inbox. Archived
 * members do not count; the feed lists no archived root.
 */
export function rollUpNeedsPerson(
  db: JuniorDatabase,
  rootConversationId: AnyPgColumn,
): SQL {
  const member = alias(juniorConversations, "needs_person_member");
  return inArray(
    rootConversationId,
    db
      .select({
        rootConversationId: sql<string>`coalesce(${member.rootConversationId}, ${member.conversationId})`,
      })
      .from(member)
      .where(
        and(
          // A literal list, so the planner can match the partial index.
          sql`${member.status} in ('needs_input', 'failed')`,
          isNull(member.archivedAt),
        ),
      ),
  );
}

/** Read the roll-up of each Conversation's tree, and whether it watches. */
export async function readConversationTreeStates(
  app: Pick<AppContext, "config" | "state">,
  db: JuniorDatabase,
  scope: ConversationSubtreeScope,
): Promise<Map<string, ConversationTreeRead>> {
  if (isEmptySubtreeScope(scope)) return new Map();
  const rows = await treeRows(db, scope, {
    treeState: rollUp,
    watchable,
  });
  const watched = await listConversationsWithWatches(app, {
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
