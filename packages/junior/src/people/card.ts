import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { threadIsActiveSql } from "@/threads/sql/status";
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
import { readPersonMergedChanges } from "@/chat/code/overview";
import { readThreadAccessFromSql } from "@/threads/access";
import { summaryFromRow } from "@/threads/reporting";
import { resolvePersonLink } from "@/chat/object-cards/person-card";
import {
  PERSON_CARD_RECENT_LIMIT,
  type PersonCardReport,
} from "./schema/person";
import { verifiedActorWhere } from "@/chat/identities/verified-user";
import { normalizeEmail } from "@/chat/identities/verified-user";

const RECENT_DAYS = 30;
const RECENT_CANDIDATES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const CARD_TTL_MS = 60_000;

function personCardTurns(db: JuniorDatabase, email: string, since: Date) {
  return db
    .select({
      occurredAt: juniorThreadMetrics.occurredAt,
      rootThreadId: sql<string>`coalesce(
        ${juniorThreads.rootThreadId},
        ${juniorThreads.threadId}
      )`.as("card_root_conversation_id"),
    })
    .from(juniorThreadMetrics)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.threadId, juniorThreadMetrics.threadId),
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
      rootThreadId: turns.rootThreadId,
    })
    .from(turns)
    .groupBy(turns.rootThreadId)
    .as("person_card_roots");
  const recentRows = await db
    .select({
      archivedAt: juniorThreads.archivedAt,
      channelName: juniorThreads.channelName,
      threadId: juniorThreads.threadId,
      createdAt: juniorThreads.createdAt,
      durationMs: juniorThreads.durationMs,
      turnActive: threadIsActiveSql(juniorThreads),
      kind: juniorThreads.kind,
      lastActivityAt: juniorThreads.lastActivityAt,
      lastTurnAt: sql`${lastTurns.lastTurnAt}`.mapWith(
        juniorThreadMetrics.occurredAt,
      ),
      parentThreadId: juniorThreads.parentThreadId,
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
      eq(juniorThreads.threadId, lastTurns.rootThreadId),
    )
    .orderBy(desc(lastTurns.lastTurnAt), asc(juniorThreads.threadId))
    .limit(RECENT_CANDIDATES);
  const access = await readThreadAccessFromSql(
    db,
    recentRows.map((row) => row.threadId),
    viewer,
  );
  const recentThreads = recentRows
    .flatMap(({ lastTurnAt, ...row }) => {
      const rowAccess = access.get(row.threadId);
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
          threadId: row.threadId,
          lastTurnAt: lastTurnAt.toISOString(),
          title: summary.displayTitle,
        },
      ];
    })
    .slice(0, PERSON_CARD_RECENT_LIMIT);
  const lastActiveAt = recentRows[0]?.lastTurnAt;
  return {
    ...(lastActiveAt
      ? { lastActiveAt: lastActiveAt.toISOString() }
      : undefined),
    recentThreads: recentThreads,
  };
}

export async function readPersonCard(
  app: Pick<BaseContext, "config" | "state"> & Pick<PluginsContext, "plugins">,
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
