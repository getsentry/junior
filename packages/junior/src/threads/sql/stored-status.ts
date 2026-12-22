import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { AUTH_WAIT_REASON_PREFIX } from "@/chat/services/auth-pause";
import type { RecordTurnsChanged } from "@/core/engine-context";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads, juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnState } from "@/db/schema/turns";
import { nextDetailVersion } from "./detail-version";
import { coreInputWaitsWhere } from "./status";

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

export async function setThreadStatus(
  db: JuniorDatabase,
  threadIds: readonly string[],
  write: ThreadStatusWrite,
  { touch }: { touch?: true } = {},
): Promise<void> {
  if (threadIds.length === 0) return;
  const thread = juniorThreads;
  const next = write.replaces
    ? sql`case when ${thread.status} = ${write.replaces} then ${write.status}::text else coalesce(${thread.status}, 'idle') end`
    : sql`${write.status}::text`;
  const status = sql<StoredThreadStatus>`case
    when ${thread.stoppedAt} is not null then 'stopped'
    when exists (${turnsIn(["queued", "running"])}) then 'working'
    when ${thread.automatedTurnLimitAt} is not null or exists (${signInWait()}) then 'needs_input'
    else ${next}
  end`;
  await db
    .update(thread)
    .set({ status, detailVersion: nextDetailVersion })
    .where(
      and(
        inArray(thread.threadId, [...threadIds]),
        touch ? undefined : sql`${thread.status} is distinct from ${status}`,
      ),
    );
}

export const recordThreadTurnsChanged: RecordTurnsChanged = async (
  { executor },
  threadId,
  change,
) => {
  await setThreadStatus(
    executor.db(),
    [threadId],
    { status: "idle", replaces: "needs_input" },
    change?.stepCommitted ? { touch: true } : {},
  );
};

function turnsIn(states: TurnState[]) {
  return sql`select 1 from ${juniorTurns} where ${and(
    eq(juniorTurns.threadId, juniorThreads.threadId),
    inArray(juniorTurns.state, states),
  )}`;
}

function signInWait() {
  return sql`${turnsIn(["waiting"])} and exists (select 1 from jsonb_array_elements_text(${juniorTurns.waitReasons}) as reason where reason like ${`${AUTH_WAIT_REASON_PREFIX}%`})`;
}

export async function settleStaleWorkingThreads(
  db: JuniorDatabase,
  limit: number,
): Promise<number> {
  const thread = juniorThreads;
  const stale = and(
    eq(thread.status, "working"),
    sql`${thread.stoppedAt} is null`,
    sql`not exists (${turnsIn(["queued", "running", "waiting"])})`,
    sql`not exists (select 1 from ${juniorTurnInbox} where ${coreInputWaitsWhere(thread.threadId)})`,
    sql`not exists (select 1 from ${juniorTurns} where ${and(
      eq(juniorTurns.threadId, thread.threadId),
      isNotNull(juniorTurns.endedAt),
      isNull(juniorTurns.endHandledAt),
    )})`,
  );
  const settled = await db
    .update(thread)
    .set({ status: "idle", detailVersion: nextDetailVersion })
    .where(
      and(
        inArray(
          thread.threadId,
          db
            .select({ threadId: thread.threadId })
            .from(thread)
            .where(stale)
            .limit(limit),
        ),
        stale,
      ),
    )
    .returning({ threadId: thread.threadId });
  return settled.length;
}
