import { and, count, desc, eq, gte, notInArray, sql } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { appendHostEvents } from "@/core/history/write";
import type { UnreadInput } from "@/core/turn/inbox";
import type {
  InputMessage,
  TakenInputMessage,
} from "@/core/turn/input-messages";
import { juniorThreadEvents } from "@/db/schema/thread-events";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";
import { unseenEvents } from "@/thread-events/store";

export type TurnStartFacts = {
  surface: string;
  laterInputIds: ReadonlySet<string>;
  legacyInputMessages: ReadonlyMap<string, InputMessage>;
};

export function turnStartedKey(turnId: string): string {
  return `turn:${turnId}:started`;
}

export async function startsTurn(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
  unread: readonly UnreadInput[],
): Promise<boolean> {
  if (unread.length === 0) return false;
  const [row] = await executor
    .db()
    .select({ placed: count() })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId));
  return unread.length >= (row?.placed ?? 0);
}

export async function writeTurnStarted(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
  taken: readonly TakenInputMessage[],
  facts: TurnStartFacts,
): Promise<void> {
  const idempotencyKey = turnStartedKey(turn.turnId);
  const [pending] = await unseenEvents(executor, turn.threadId, [
    { idempotencyKey },
  ]);
  if (!pending) return;
  const inputMessageIds = taken.map((input) => input.messageId);
  const throughSeq = await latestMessageSeq(
    { executor },
    turn.threadId,
    taken
      .filter((input) => facts.laterInputIds.has(input.inputId))
      .map((input) => input.messageId),
  );
  await appendHostEvents(executor, turn.threadId, turn.turnId, [
    {
      type: "turn_started",
      schemaVersion: 1,
      idempotencyKey,
      createdAtMs: Date.now(),
      payload: {
        turnId: turn.turnId,
        inputMessageIds,
        surface: facts.surface,
        ...(throughSeq === undefined
          ? undefined
          : { threadContextThroughSeq: throughSeq }),
      },
    },
  ]);
}

async function latestMessageSeq(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  excludedMessageIds: readonly string[],
): Promise<number | undefined> {
  const messageId = sql<string>`${juniorThreadEvents.payload}->>'messageId'`;
  const [row] = await executor
    .db()
    .select({ seq: sql<number | null>`max(${juniorThreadEvents.seq})` })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "message"),
        gte(
          juniorThreadEvents.seq,
          await historyFromSeq({ executor }, threadId),
        ),
        excludedMessageIds.length > 0
          ? notInArray(messageId, [...excludedMessageIds])
          : undefined,
      ),
    );
  return row?.seq == null ? undefined : Number(row.seq);
}

async function historyFromSeq(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<number> {
  const [row] = await executor
    .db()
    .select({
      fromSeq: sql<
        number | null
      >`(${juniorThreadEvents.payload}->>'historyFromSeq')::int`,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "messages_summarized"),
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(1);
  return row?.fromSeq == null ? 0 : Number(row.fromSeq);
}
