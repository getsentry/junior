import type { AppContext } from "@/app/context-types";
import { turnStartedKey } from "@/threads/turn-keys";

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
