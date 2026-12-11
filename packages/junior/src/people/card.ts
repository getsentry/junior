import type { AppContext } from "@/app/context-types";
import { threadExecutionStatusSql } from "@/threads/sql/status";
import type { JuniorDatabase } from "@/db/db";
import type { StateAdapter } from "chat";
import { createHash } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { getDashboardPersonLink } from "@/chat/dashboard-link";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import { createCache } from "@/chat/state/cache";
import {
  juniorThreadMetrics,
  juniorThreads,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import { readPersonMergedChanges } from "@/api/code/overview";
import { readThreadAccessFromSql } from "@/threads/access";
import { summaryFromRow } from "@/threads/reporting";
import { resolvePersonLink } from "@/api/objects/person";
import {
  PERSON_CARD_RECENT_LIMIT,
  type PersonCardReport,
} from "./schema/person";
import { normalizeEmail, verifiedActorWhere } from "./person-report";

// The card finds the last Turn and the recent Conversations in the last
// month. It reads a bounded range of the (actor Identity, time) index of the
// metric rows.
const RECENT_DAYS = 30;
// Some recent Conversations can be private to the viewer, so read a few
// more than the card lists.
const RECENT_CANDIDATES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const CARD_TTL_MS = 60_000;

// One row per Turn of a verified person since `since`, with its root
// Conversation. Every Run has one `duration_ms` row.
function personCardTurns(db: JuniorDatabase, email: string, since: Date) {
  return db
    .select({
      occurredAt: juniorThreadMetrics.occurredAt,
      rootConversationId: sql<string>`coalesce(
        ${juniorThreads.rootConversationId},
        ${juniorThreads.conversationId}
      )`.as("card_root_conversation_id"),
    })
    .from(juniorThreadMetrics)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.conversationId, juniorThreadMetrics.conversationId),
    )
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreadMetrics.actorIdentityId),
    )
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(
      and(
        verifiedActorWhere(email),
        eq(juniorThreadMetrics.metric, "duration_ms"),
        gte(juniorThreadMetrics.occurredAt, since),
      ),
    )
    .as("person_card_turns");
}

async function readPersonActivity(
  db: JuniorDatabase,
  email: string,
  viewer: User,
  nowMs: number,
): Promise<PersonCardReport["activity"]> {
  const turns = personCardTurns(
    db,
    email,
    new Date(nowMs - RECENT_DAYS * DAY_MS),
  );
  const lastTurns = db
    .select({
      lastTurnAt: sql<Date>`max(${turns.occurredAt})`.as("card_last_turn_at"),
      rootConversationId: turns.rootConversationId,
    })
    .from(turns)
    .groupBy(turns.rootConversationId)
    .as("person_card_roots");
  const recentRows = await db
    .select({
      archivedAt: juniorThreads.archivedAt,
      channelName: juniorThreads.channelName,
      conversationId: juniorThreads.conversationId,
      createdAt: juniorThreads.createdAt,
      durationMs: juniorThreads.durationMs,
      executionStatus: threadExecutionStatusSql(juniorThreads),
      executionUpdatedAt: juniorThreads.executionUpdatedAt,
      kind: juniorThreads.kind,
      lastActivityAt: juniorThreads.lastActivityAt,
      lastTurnAt: sql`${lastTurns.lastTurnAt}`.mapWith(
        juniorThreadMetrics.occurredAt,
      ),
      parentConversationId: juniorThreads.parentConversationId,
      source: juniorThreads.source,
      status: threadStatusColumn(juniorThreads),
      stoppedAt: juniorThreads.stoppedAt,
      title: juniorThreads.title,
      updatedAt: juniorThreads.updatedAt,
      usage: juniorThreads.usage,
    })
    .from(lastTurns)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.conversationId, lastTurns.rootConversationId),
    )
    .orderBy(desc(lastTurns.lastTurnAt), asc(juniorThreads.conversationId))
    .limit(RECENT_CANDIDATES);
  // The card names only Conversations that the viewer may read: public
  // ones, and private ones that they take part in.
  const access = await readThreadAccessFromSql(
    db,
    recentRows.map((row) => row.conversationId),
    viewer,
  );
  const recentConversations = recentRows
    .flatMap(({ lastTurnAt, ...row }) => {
      const rowAccess = access.get(row.conversationId);
      if (!rowAccess?.canViewPrivateContent) return [];
      const summary = summaryFromRow(
        {
          ...row,
          destinationId: rowAccess.destinationId ?? null,
          email: null,
          fullName: null,
          handle: null,
          providerSubjectId: null,
        },
        { access: rowAccess },
      );
      return [
        {
          threadId: row.conversationId,
          lastTurnAt: lastTurnAt.toISOString(),
          title: summary.displayTitle,
        },
      ];
    })
    .slice(0, PERSON_CARD_RECENT_LIMIT);
  // The newest root holds the last Turn, readable or not.
  const lastActiveAt = recentRows[0]?.lastTurnAt;
  return {
    ...(lastActiveAt
      ? { lastActiveAt: lastActiveAt.toISOString() }
      : undefined),
    recentThreads: recentConversations,
  };
}

/**
 * Read the card of one person for a viewer: their object card, the code
 * changes they merged most recently, and their recent Junior activity. Each
 * viewer and person pair is cached briefly, so a reader who hovers the same
 * person again reads nothing.
 */
export async function readPersonCard(
  app: Pick<AppContext, "config" | "plugins" | "state">,
  db: JuniorDatabase,
  state: StateAdapter,
  email: string,
  viewer: User,
): Promise<PersonCardReport> {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    return {
      activity: { recentThreads: [] },
      mergedChanges: [],
    };
  }
  const link = getDashboardPersonLink(app, normalizedEmail);
  const key = `${viewer.id}:${createHash("sha256").update(normalizedEmail).digest("hex")}`;
  return createCache(state, "person-cards").getOrLoad(key, async () => {
    const [card, activity, mergedChanges] = await Promise.all([
      link ? resolvePersonLink(app, db, new URL(link)) : undefined,
      readPersonActivity(db, normalizedEmail, viewer, Date.now()),
      // The People profile lists the same code changes to every viewer.
      readPersonMergedChanges(app, db, {
        email: normalizedEmail,
        limit: PERSON_CARD_RECENT_LIMIT,
      }),
    ]);
    const value: PersonCardReport = {
      activity,
      ...(card ? { card: { ...card, plugin: "junior" } } : undefined),
      mergedChanges,
    };
    return { ttlMs: CARD_TTL_MS, value };
  });
}
