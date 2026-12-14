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

export function threadStatusColumn(conversation: {
  status: AnyPgColumn;
}): SQL<StoredThreadStatus> {
  return sql<StoredThreadStatus>`coalesce(${conversation.status}, 'idle')`;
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
  conversationIds: readonly string[],
  write: ThreadStatusWrite,
): Promise<void> {
  if (conversationIds.length === 0) return;
  const conversation = juniorThreads;
  const blocked =
    write.status === "working" || write.status === "stopped"
      ? []
      : await waitingForPerson(db, conversationIds);
  if (blocked.length > 0) {
    await db
      .update(conversation)
      .set({ status: "needs_input", detailVersion: nextDetailVersion })
      .where(
        and(
          inArray(conversation.conversationId, blocked),
          sql`${conversation.status} is distinct from 'needs_input'`,
          sql`${conversation.stoppedAt} is null`,
        ),
      );
  }
  const rest = conversationIds.filter((id) => !blocked.includes(id));
  if (rest.length === 0) return;
  await db
    .update(conversation)
    .set({ status: write.status, detailVersion: nextDetailVersion })
    .where(
      and(
        inArray(conversation.conversationId, rest),
        sql`${conversation.status} is distinct from ${write.status}`,
        write.status === "stopped"
          ? undefined
          : sql`${conversation.stoppedAt} is null`,
        write.replaces ? eq(conversation.status, write.replaces) : undefined,
        write.endedTurnId
          ? sql`not exists (${laterTurnStart(write.endedTurnId)})`
          : undefined,
      ),
    );
}

async function waitingForPerson(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<string[]> {
  const conversation = juniorThreads;
  const signInWait = db
    .select({ one: sql`1` })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversation.conversationId),
        eq(juniorTurns.state, "waiting"),
        sql`exists (select 1 from jsonb_array_elements_text(${juniorTurns.waitReasons}) as reason where reason like ${`${AUTH_WAIT_REASON_PREFIX}%`})`,
      ),
    );
  const rows = await db
    .select({ conversationId: conversation.conversationId })
    .from(conversation)
    .where(
      and(
        inArray(conversation.conversationId, [...conversationIds]),
        or(isNotNull(conversation.automatedTurnLimitAt), exists(signInWait)),
      ),
    );
  return rows.map((row) => row.conversationId);
}

function laterTurnStart(turnId: string) {
  const events = juniorThreadEvents;
  const onConversation = eq(
    events.conversationId,
    juniorThreads.conversationId,
  );
  return sql`select 1 from ${events}
    where ${and(onConversation, eq(events.type, "turn_started"))}
    and ${events.seq} > (
      select ${events.seq} from ${events}
      where ${and(onConversation, eq(events.idempotencyKey, turnStartedKey(turnId)))}
    )`;
}

export async function settleStaleWorkingThreads(
  db: JuniorDatabase,
  limit: number,
): Promise<number> {
  const conversation = juniorThreads;
  const events = juniorThreadEvents;
  const latestTurnEvent = sql<
    string | null
  >`(select ${events.type} from ${events}
    where ${and(
      eq(events.conversationId, conversation.conversationId),
      inArray(events.type, ["turn_started", "turn_completed", "turn_failed"]),
    )}
    order by ${events.seq} desc limit 1)`;
  const stale = and(
    eq(conversation.status, "working"),
    sql`${conversation.stoppedAt} is null`,
    sql`not ${mainExecutionIsActiveSql(conversation)}`,
    sql`not exists (select 1 from ${juniorTurnInbox} where ${coreInputWaitsWhere(conversation.conversationId)})`,
    sql`${latestTurnEvent} in ('turn_completed', 'turn_failed')`,
    sql`not exists (select 1 from ${juniorTurns} where ${and(
      eq(juniorTurns.conversationId, conversation.conversationId),
      inArray(juniorTurns.state, ["queued", "running", "waiting"]),
    )})`,
  );
  const settled = await db
    .update(conversation)
    .set({
      status: sql<StoredThreadStatus>`case when ${latestTurnEvent} = 'turn_failed' then 'failed' else 'idle' end`,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        inArray(
          conversation.conversationId,
          db
            .select({ conversationId: conversation.conversationId })
            .from(conversation)
            .where(stale)
            .limit(limit),
        ),
        stale,
      ),
    )
    .returning({ conversationId: conversation.conversationId });
  return settled.length;
}
