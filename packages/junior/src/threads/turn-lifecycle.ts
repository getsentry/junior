import { and, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";
import { turnStartedKey } from "@/core/turn/started";

export interface StartThreadTurnInput {
  threadId: string;
  createdAtMs: number;
  inputMessageIds: string[];
  surface: "slack" | "api" | "scheduler" | "internal";
  threadContextThroughSeq?: number | undefined;
  turnId: string;
}

interface TurnStart {
  seq: number;
  startedAtMs: number;
}

export async function loadTurnStart(
  app: Pick<AppContext, "sql" | "stores">,
  threadId: string,
  turnId: string,
): Promise<TurnStart | undefined> {
  const event = await app.stores.events.loadByIdempotencyKey(
    threadId,
    turnStartedKey(turnId),
  );
  return event?.data.type === "turn_started"
    ? { seq: event.seq, startedAtMs: event.createdAtMs }
    : undefined;
}

export function turnTerminalKey(turnId: string): string {
  return `turn:${turnId}:terminal`;
}

export async function hasTurnStarted(
  ctx: { executor: JuniorSqlDatabase },
  turn: { threadId: string; turnId: string },
): Promise<boolean> {
  return await hasTurnEvent(ctx, turn.threadId, turnStartedKey(turn.turnId));
}

export async function hasTurnEnded(
  ctx: { executor: JuniorSqlDatabase },
  turn: { threadId: string; turnId: string },
): Promise<boolean> {
  return await hasTurnEvent(ctx, turn.threadId, turnTerminalKey(turn.turnId));
}

async function hasTurnEvent(
  { executor }: { executor: JuniorSqlDatabase },
  threadId: string,
  idempotencyKey: string,
): Promise<boolean> {
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  return row !== undefined;
}
