import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { ThreadEventData } from "@/threads/history";
import { AUTH_WAIT_REASON_PREFIX } from "@/chat/services/auth-pause";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import { turnStartedKey } from "@/threads/turn-keys";
import { nextDetailVersion } from "./detail-version";
import { coreInputWaitsWhere, mainExecutionIsActiveSql } from "./status";

export type StoredThreadStatus =
  | "working"
  | "needs_input"
  | "failed"
  | "stopped"
  | "idle"
  | "done";

export function threadStatusColumn(thread: {
  status: AnyPgColumn;
}): SQL<StoredThreadStatus> {
  return sql<StoredThreadStatus>`coalesce(${thread.status}, 'idle')`;
}

export interface ThreadStatusWrite {
  status: StoredThreadStatus;
  endedTurnId?: string;
  replaces?: StoredThreadStatus;
}

export function turnEndStatus(input: {
  awaitingAnswer?: true | undefined;
  liveWatch?: true | undefined;
  outcome: "success" | "no_reply" | "cancelled" | "blocked";
}): StoredThreadStatus | undefined {
  if (input.outcome === "cancelled") return undefined;
  if (input.awaitingAnswer) return "needs_input";
  if (input.liveWatch) return "idle";
  /*
   * TODO(dcramer): For a child agent, ask the classifier whether its result
   * completes the parent's task (`done`), and read `idle` if not.
   */
  return input.outcome === "success" || input.outcome === "no_reply"
    ? "done"
    : "idle";
}

export function eventStatus(
  data: ThreadEventData,
): ThreadStatusWrite | undefined {
  switch (data.type) {
    case "turn_started":
      return { status: "working" };
    case "turn_completed": {
      const status = turnEndStatus({ outcome: data.outcome });
      return status ? { status, endedTurnId: data.turnId } : undefined;
    }
    case "turn_failed":
      return { status: "failed", endedTurnId: data.turnId };
    case "authorization_requested":
      return { status: "needs_input" };
    case "authorization_completed":
      return { status: "working" };
    case "message":
      return data.role === "user" &&
        data.meta?.["explicitMention"] !== false &&
        data.meta?.["skippedReason"] === undefined
        ? { status: "done", replaces: "needs_input" }
        : undefined;
    default:
      return undefined;
  }
}

export async function setThreadStatus(
  db: JuniorDatabase,
  threadIds: readonly string[],
  write: ThreadStatusWrite,
): Promise<void> {
  if (threadIds.length === 0) return;
  const thread = juniorThreads;
  const blocked =
    write.status === "working" || write.status === "stopped"
      ? []
      : await waitingForPerson(db, threadIds);
  if (blocked.length > 0) {
    await db
      .update(thread)
      .set({ status: "needs_input", detailVersion: nextDetailVersion })
      .where(
        and(
          inArray(thread.conversationId, blocked),
          sql`${thread.status} is distinct from 'needs_input'`,
          sql`${thread.stoppedAt} is null`,
        ),
      );
  }
  const rest = threadIds.filter((id) => !blocked.includes(id));
  if (rest.length === 0) return;
  await db
    .update(thread)
    .set({ status: write.status, detailVersion: nextDetailVersion })
    .where(
      and(
        inArray(thread.conversationId, rest),
        sql`${thread.status} is distinct from ${write.status}`,
        write.status === "stopped"
          ? undefined
          : sql`${thread.stoppedAt} is null`,
        write.replaces ? eq(thread.status, write.replaces) : undefined,
        write.endedTurnId
          ? sql`not exists (${laterTurnStart(write.endedTurnId)})`
          : undefined,
      ),
    );
}

async function waitingForPerson(
  db: JuniorDatabase,
  threadIds: readonly string[],
): Promise<string[]> {
  const thread = juniorThreads;
  const signInWait = db
    .select({ one: sql`1` })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, thread.conversationId),
        eq(juniorTurns.state, "waiting"),
        sql`exists (select 1 from jsonb_array_elements_text(${juniorTurns.waitReasons}) as reason where reason like ${`${AUTH_WAIT_REASON_PREFIX}%`})`,
      ),
    );
  const rows = await db
    .select({ conversationId: thread.conversationId })
    .from(thread)
    .where(
      and(
        inArray(thread.conversationId, [...threadIds]),
        or(isNotNull(thread.automatedTurnLimitAt), exists(signInWait)),
      ),
    );
  return rows.map((row) => row.conversationId);
}

function laterTurnStart(turnId: string) {
  const events = juniorThreadEvents;
  const onThread = eq(events.conversationId, juniorThreads.conversationId);
  return sql`select 1 from ${events}
    where ${and(onThread, eq(events.type, "turn_started"))}
    and ${events.seq} > (
      select ${events.seq} from ${events}
      where ${and(onThread, eq(events.idempotencyKey, turnStartedKey(turnId)))}
    )`;
}

export async function settleStaleWorkingThreads(
  db: JuniorDatabase,
  limit: number,
): Promise<number> {
  const thread = juniorThreads;
  const events = juniorThreadEvents;
  const latestTurnEvent = sql<
    string | null
  >`(select ${events.type} from ${events}
    where ${and(
      eq(events.conversationId, thread.conversationId),
      inArray(events.type, ["turn_started", "turn_completed", "turn_failed"]),
    )}
    order by ${events.seq} desc limit 1)`;
  const stale = and(
    eq(thread.status, "working"),
    sql`${thread.stoppedAt} is null`,
    sql`not ${mainExecutionIsActiveSql(thread)}`,
    sql`not exists (select 1 from ${juniorTurnInbox} where ${coreInputWaitsWhere(thread.conversationId)})`,
    sql`${latestTurnEvent} in ('turn_completed', 'turn_failed')`,
    sql`not exists (select 1 from ${juniorTurns} where ${and(
      eq(juniorTurns.conversationId, thread.conversationId),
      inArray(juniorTurns.state, ["queued", "running", "waiting"]),
    )})`,
  );
  const settled = await db
    .update(thread)
    .set({
      status: sql<StoredThreadStatus>`case when ${latestTurnEvent} = 'turn_failed' then 'failed' else 'idle' end`,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        inArray(
          thread.conversationId,
          db
            .select({ conversationId: thread.conversationId })
            .from(thread)
            .where(stale)
            .limit(limit),
        ),
        stale,
      ),
    )
    .returning({ conversationId: thread.conversationId });
  return settled.length;
}
