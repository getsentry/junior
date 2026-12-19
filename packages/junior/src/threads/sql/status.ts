import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { EndedTurn } from "@/threads/turn-update";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import type { JuniorDatabase } from "@/db/db";

export interface ThreadStatusColumns {
  threadId: AnyPgColumn;
}

export function coreInputWaitsWhere(
  threadId: AnyPgColumn | string,
): SQL | undefined {
  return and(
    eq(juniorTurnInbox.threadId, threadId),
    isNull(juniorTurnInbox.turnId),
    isNull(juniorTurnInbox.droppedAt),
  );
}

function openWorkThreadIdsSql(): SQL {
  return sql`select ${juniorTurns.threadId} from ${juniorTurns} where ${inArray(
    juniorTurns.state,
    ["queued", "running"],
  )} union select ${juniorTurnInbox.threadId} from ${juniorTurnInbox} where ${and(
    isNull(juniorTurnInbox.turnId),
    isNull(juniorTurnInbox.droppedAt),
  )}`;
}

export function threadIsActiveSql(thread: ThreadStatusColumns): SQL<boolean> {
  return sql<boolean>`(${thread.threadId} in (${openWorkThreadIdsSql()}))`;
}

export function threadLastProgressAtSql(
  thread: Pick<typeof juniorThreads, "lastActivityAt" | "stoppedAt">,
): SQL<Date> {
  return sql<Date>`greatest(${thread.lastActivityAt}, ${thread.stoppedAt})`.mapWith(
    thread.lastActivityAt,
  );
}

export function threadLastTurnOutcomeSql(
  thread: ThreadStatusColumns,
): SQL<EndedTurn["outcome"] | "failed" | null> {
  return sql<
    EndedTurn["outcome"] | "failed" | null
  >`(select case when ${juniorThreadEvents.type} = 'turn_failed' then 'failed' else ${juniorThreadEvents.payload}->>'outcome' end from ${juniorThreadEvents} where ${and(
    eq(juniorThreadEvents.threadId, thread.threadId),
    inArray(juniorThreadEvents.type, ["turn_completed", "turn_failed"]),
  )} and coalesce(${juniorThreadEvents.payload}->>'outcome', '') <> 'cancelled' order by ${juniorThreadEvents.seq} desc limit 1)`;
}

export async function threadWorkOpen(
  db: JuniorDatabase,
  threadId: string,
): Promise<boolean> {
  const [openTurn] = await db
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.threadId, threadId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .limit(1);
  if (openTurn) return true;
  const [waiting] = await db
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .where(coreInputWaitsWhere(threadId))
    .limit(1);
  return waiting !== undefined;
}
