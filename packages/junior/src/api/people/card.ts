import type { AppContext } from "@/app/context-types";
import { conversationExecutionStatusSql } from "@/chat/conversations/sql/status";
import type { JuniorDatabase } from "@/db/db";
import type { StateAdapter } from "chat";
import { createHash } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { getDashboardPersonLink } from "@/chat/dashboard-link";
import { conversationStatusColumn } from "@/chat/conversations/sql/stored-status";
import { createCache } from "@/chat/state/cache";
import {
  juniorConversationMetrics,
  juniorConversations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import { readPersonMergedChanges } from "../code/overview";
import { readConversationAccessFromSql } from "../conversations/access";
import { summaryFromRow } from "../conversations/reporting";
import { resolvePersonLink } from "../objects/person";
import {
  PERSON_CARD_RECENT_LIMIT,
  type PersonCardReport,
} from "../schema/person";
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
      occurredAt: juniorConversationMetrics.occurredAt,
      rootConversationId: sql<string>`coalesce(
        ${juniorConversations.rootConversationId},
        ${juniorConversations.conversationId}
      )`.as("card_root_conversation_id"),
    })
    .from(juniorConversationMetrics)
    .innerJoin(
      juniorConversations,
      eq(
        juniorConversations.conversationId,
        juniorConversationMetrics.conversationId,
      ),
    )
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorConversationMetrics.actorIdentityId),
    )
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(
      and(
        verifiedActorWhere(email),
        eq(juniorConversationMetrics.metric, "duration_ms"),
        gte(juniorConversationMetrics.occurredAt, since),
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
      archivedAt: juniorConversations.archivedAt,
      channelName: juniorConversations.channelName,
      conversationId: juniorConversations.conversationId,
      createdAt: juniorConversations.createdAt,
      durationMs: juniorConversations.durationMs,
      executionStatus: conversationExecutionStatusSql(juniorConversations),
      executionUpdatedAt: juniorConversations.executionUpdatedAt,
      kind: juniorConversations.kind,
      lastActivityAt: juniorConversations.lastActivityAt,
      lastTurnAt: sql`${lastTurns.lastTurnAt}`.mapWith(
        juniorConversationMetrics.occurredAt,
      ),
      parentConversationId: juniorConversations.parentConversationId,
      source: juniorConversations.source,
      status: conversationStatusColumn(juniorConversations),
      stoppedAt: juniorConversations.stoppedAt,
      title: juniorConversations.title,
      updatedAt: juniorConversations.updatedAt,
      usage: juniorConversations.usage,
    })
    .from(lastTurns)
    .innerJoin(
      juniorConversations,
      eq(juniorConversations.conversationId, lastTurns.rootConversationId),
    )
    .orderBy(
      desc(lastTurns.lastTurnAt),
      asc(juniorConversations.conversationId),
    )
    .limit(RECENT_CANDIDATES);
  // The card names only Conversations that the viewer may read: public
  // ones, and private ones that they take part in.
  const access = await readConversationAccessFromSql(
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
          conversationId: row.conversationId,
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
    recentConversations,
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
      activity: { recentConversations: [] },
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
