import {
  type AnyColumn,
  type SQL,
  type SQLWrapper,
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lt,
  min,
  notInArray,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import type { JuniorDatabase } from "@/db/db";
import type { MailboxDelivery, WaitingInput } from "@/core/turn/place";
import type { Turn } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema/turns";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";
import { juniorThreadEvents } from "@/db/schema/thread-events";
import type {
  TurnDestination,
  TurnInputTraceContext,
  TurnSource,
} from "@/db/schema/turn-inbox";

export type TurnInput = {
  conversationId: string;
  actorIdentityId: string | null;
  source: TurnSource;
  groupKey: string;
  destination: TurnDestination | null;
  destinationKey: string | null;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  sentAt: Date;
  traceContext?: TurnInputTraceContext;
};

export async function findInputTurn(
  { executor }: Pick<EngineContext, "executor">,
  args: { conversationId: string; idempotencyKey: string },
): Promise<Turn | undefined> {
  const [turn] = await executor
    .db()
    .select({ turnId: juniorTurns.id, state: juniorTurns.state })
    .from(juniorTurnInbox)
    .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
    .where(
      and(
        eq(juniorTurnInbox.conversationId, args.conversationId),
        eq(juniorTurnInbox.idempotencyKey, args.idempotencyKey),
      ),
    );
  return turn;
}

export async function hasInput(
  { executor }: Pick<EngineContext, "executor">,
  args: { conversationId: string; idempotencyKey: string },
): Promise<boolean> {
  const [row] = await executor
    .db()
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, args.conversationId),
        eq(juniorTurnInbox.idempotencyKey, args.idempotencyKey),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function findWaitingInputs(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<{ inputs: WaitingInput[]; nowMs: number }> {
  const rows = await executor
    .db()
    .select({
      nowMs: sql`extract(epoch from statement_timestamp()) * 1000`.mapWith(
        Number,
      ),
      inputId: juniorTurnInbox.id,
      groupKey: juniorTurnInbox.groupKey,
      delivery: juniorTurnInbox.delivery,
      source: juniorTurnInbox.source,
      sentAt: juniorTurnInbox.sentAt,
      receivedAt: juniorTurnInbox.createdAt,
    })
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, threadId),
        isNull(juniorTurnInbox.turnId),
        isNull(juniorTurnInbox.droppedAt),
      ),
    )
    .orderBy(
      asc(juniorTurnInbox.sentAt),
      asc(juniorTurnInbox.createdAt),
      asc(juniorTurnInbox.idempotencyKey),
    );
  return {
    inputs: rows.map((row) => ({
      inputId: row.inputId,
      groupKey: row.groupKey,
      delivery: row.delivery,
      source: row.source,
      sentAt: row.sentAt,
      receivedAt: row.receivedAt,
    })),
    nowMs: rows[0]?.nowMs ?? Date.now(),
  };
}

export function hasOpenWorkSql(threadId: AnyColumn): SQL<boolean> {
  return sql<boolean>`(exists (select 1 from ${juniorTurns} where ${and(
    eq(juniorTurns.conversationId, threadId),
    inArray(juniorTurns.state, ["queued", "running", "waiting"]),
  )}) or exists (select 1 from ${juniorTurnInbox} where ${and(
    eq(juniorTurnInbox.conversationId, threadId),
    isNull(juniorTurnInbox.turnId),
    isNull(juniorTurnInbox.droppedAt),
  )}))`;
}

export async function findOpenInputKeys(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<string[]> {
  const rows = await executor
    .db()
    .select({ idempotencyKey: juniorTurnInbox.idempotencyKey })
    .from(juniorTurnInbox)
    .leftJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
    .where(
      and(
        eq(juniorTurnInbox.conversationId, threadId),
        or(
          and(
            isNull(juniorTurnInbox.turnId),
            isNull(juniorTurnInbox.droppedAt),
          ),
          inArray(juniorTurns.state, ["queued", "running", "waiting"]),
        ),
      ),
    );
  return rows.map((row) => row.idempotencyKey);
}

export async function hasOpenInputFrom(
  { executor }: Pick<EngineContext, "executor">,
  args: { actorIdentityId: string; threadId: string },
): Promise<boolean> {
  const rows = await executor
    .db()
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .leftJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
    .where(
      and(
        eq(juniorTurnInbox.conversationId, args.threadId),
        eq(juniorTurnInbox.actorIdentityId, args.actorIdentityId),
        or(
          and(
            isNull(juniorTurnInbox.turnId),
            isNull(juniorTurnInbox.droppedAt),
          ),
          inArray(juniorTurns.state, ["queued", "running", "waiting"]),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function findUnplacedThreads(
  { executor }: Pick<EngineContext, "executor">,
  { staleMs, limit }: { staleMs: number; limit: number },
): Promise<Array<{ conversationId: string; stalledMs: number }>> {
  const db = executor.db();
  const staleAt = sql`now() - make_interval(secs => ${staleMs / 1000})`;
  const rows = await db
    .select({
      conversationId: juniorTurnInbox.conversationId,
      oldest: min(juniorTurnInbox.createdAt),
    })
    .from(juniorTurnInbox)
    .where(
      and(
        isNull(juniorTurnInbox.turnId),
        isNull(juniorTurnInbox.droppedAt),
        lt(juniorTurnInbox.createdAt, staleAt),
        notExists(
          db
            .select({ one: sql`1` })
            .from(juniorTurns)
            .where(
              and(
                eq(juniorTurns.conversationId, juniorTurnInbox.conversationId),
                or(
                  inArray(juniorTurns.state, ["queued", "running"]),
                  gt(juniorTurns.endedAt, staleAt),
                ),
              ),
            ),
        ),
      ),
    )
    .groupBy(juniorTurnInbox.conversationId)
    .limit(limit);
  const nowMs = Date.now();
  return rows.map((row) => ({
    conversationId: row.conversationId,
    stalledMs: row.oldest ? Math.max(0, nowMs - row.oldest.getTime()) : 0,
  }));
}

const firstPlacedInput = [
  asc(juniorTurnInbox.createdAt),
  asc(juniorTurnInbox.id),
];

export async function findTurnDestination(
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<TurnDestination | null> {
  return (await findTurnPlace(engineCtx, turnId))?.destination ?? null;
}

export async function findTurnPlace(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<{
  destination: TurnDestination;
  destinationKey: string;
} | null> {
  const [input] = await executor
    .db()
    .select({
      destination: juniorTurnInbox.destination,
      destinationKey: juniorTurnInbox.destinationKey,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(...firstPlacedInput)
    .limit(1);
  if (!input?.destination) {
    return null;
  }
  if (input.destinationKey === null) {
    throw new Error(`Turn ${turnId} has a Destination with no key`);
  }
  return {
    destination: input.destination,
    destinationKey: input.destinationKey,
  };
}

export async function findTurnSource(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<TurnInput["source"] | undefined> {
  const [input] = await executor
    .db()
    .select({ source: juniorTurnInbox.source })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(...firstPlacedInput)
    .limit(1);
  return input?.source;
}

export async function findTurnActor(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<string | undefined> {
  const [input] = await executor
    .db()
    .select({ actorIdentityId: juniorTurnInbox.actorIdentityId })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(...firstPlacedInput)
    .limit(1);
  return input?.actorIdentityId ?? undefined;
}

export type TurnInputRecord = Pick<
  TurnInput,
  "idempotencyKey" | "payload" | "source"
> & {
  inputId: string;
};

export async function findTurnInputs(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<TurnInputRecord[]> {
  return executor
    .db()
    .select({
      idempotencyKey: juniorTurnInbox.idempotencyKey,
      inputId: juniorTurnInbox.id,
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

const INPUT_EVENT_KEY_PREFIX = "inbox:";

export type UnreadInput = Pick<
  TurnInput,
  "actorIdentityId" | "groupKey" | "payload" | "sentAt" | "source"
> & {
  inputId: string;
  traceContext: TurnInputTraceContext | null;
  attemptedAt: Date | null;
};

export async function findInputsReadBefore(
  { executor }: Pick<EngineContext, "executor">,
  args: { turnId: string; seq: number },
): Promise<Pick<TurnInput, "source">[]> {
  return executor
    .db()
    .select({ source: juniorTurnInbox.source })
    .from(juniorTurnInbox)
    .innerJoin(
      juniorThreadEvents,
      and(
        eq(juniorThreadEvents.threadId, juniorTurnInbox.conversationId),
        eq(
          juniorThreadEvents.idempotencyKey,
          sql`${INPUT_EVENT_KEY_PREFIX}::text || ${juniorTurnInbox.id}::text`,
        ),
      ),
    )
    .where(
      and(
        eq(juniorTurnInbox.turnId, args.turnId),
        lt(juniorThreadEvents.seq, args.seq),
      ),
    )
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

export async function findFailedUnreadInputs(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<Array<{ inputId: string; payload: unknown }>> {
  return await executor
    .db()
    .select({ inputId: juniorTurnInbox.id, payload: juniorTurnInbox.payload })
    .from(juniorTurnInbox)
    .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
    .where(
      and(
        eq(juniorTurnInbox.conversationId, threadId),
        eq(juniorTurns.state, "failed"),
        isNull(juniorTurnInbox.droppedAt),
        notRead({ executor }),
      ),
    );
}

export function inputEventKey(inputId: string): string {
  return `${INPUT_EVENT_KEY_PREFIX}${inputId}`;
}

function notRead({ executor }: Pick<EngineContext, "executor">) {
  const readEvent = executor
    .db()
    .select({ one: sql`1` })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, juniorTurnInbox.conversationId),
        eq(
          juniorThreadEvents.idempotencyKey,
          sql`${INPUT_EVENT_KEY_PREFIX}::text || ${juniorTurnInbox.id}::text`,
        ),
      ),
    );
  return notExists(readEvent);
}

export async function mergeUnclaimedInputPayload(
  { executor }: Pick<EngineContext, "executor">,
  input: Pick<TurnInput, "conversationId" | "idempotencyKey">,
  fields: Record<string, unknown>,
  where: SQL,
): Promise<void> {
  await executor
    .db()
    .update(juniorTurnInbox)
    .set({
      payload: sql`${juniorTurnInbox.payload} || ${JSON.stringify(fields)}::jsonb`,
    })
    .where(
      and(
        eq(juniorTurnInbox.conversationId, input.conversationId),
        eq(juniorTurnInbox.idempotencyKey, input.idempotencyKey),
        isNull(juniorTurnInbox.droppedAt),
        isNull(juniorTurnInbox.attemptedAt),
        notRead({ executor }),
        where,
      ),
    );
}

function awaitsRead({ executor }: Pick<EngineContext, "executor">) {
  const openTurn = executor
    .db()
    .select({ one: sql`1` })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.id, juniorTurnInbox.turnId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    );
  return and(
    isNull(juniorTurnInbox.droppedAt),
    notRead({ executor }),
    or(isNull(juniorTurnInbox.turnId), exists(openTurn)),
  );
}

function unreadOf(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
) {
  return and(eq(juniorTurnInbox.turnId, turnId), notRead({ executor }));
}

export async function hasUnreadInput(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  where: SQL,
): Promise<boolean> {
  const rows = await executor
    .db()
    .select({ one: sql`1` })
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, threadId),
        awaitsRead({ executor }),
        where,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

const unreadColumns = {
  inputId: juniorTurnInbox.id,
  actorIdentityId: juniorTurnInbox.actorIdentityId,
  groupKey: juniorTurnInbox.groupKey,
  payload: juniorTurnInbox.payload,
  sentAt: juniorTurnInbox.sentAt,
  source: juniorTurnInbox.source,
  traceContext: juniorTurnInbox.traceContext,
  attemptedAt: juniorTurnInbox.attemptedAt,
};

const sourcedUnreadColumns = {
  ...unreadColumns,
  delivery: juniorTurnInbox.delivery,
  destination: juniorTurnInbox.destination,
  turnId: juniorTurnInbox.turnId,
  idempotencyKey: juniorTurnInbox.idempotencyKey,
  receivedAt: juniorTurnInbox.createdAt,
};

export async function findUnreadInputsWhere(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  where?: SQL,
): Promise<SourcedUnreadInput[]> {
  return executor
    .db()
    .select(sourcedUnreadColumns)
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, threadId),
        awaitsRead({ executor }),
        where,
      ),
    )
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

export async function findUnreadInputs(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<UnreadInput[]> {
  return executor
    .db()
    .select(unreadColumns)
    .from(juniorTurnInbox)
    .where(unreadOf({ executor }, turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

export type SourcedUnreadInput = UnreadInput &
  Pick<TurnInput, "destination" | "idempotencyKey"> & {
    delivery: MailboxDelivery;
    turnId: string | null;
    receivedAt: Date;
  };

export async function findSourcedUnreadInputs(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<SourcedUnreadInput[]> {
  return executor
    .db()
    .select(sourcedUnreadColumns)
    .from(juniorTurnInbox)
    .where(unreadOf({ executor }, turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

export async function findSourcedInputsById(
  { executor }: Pick<EngineContext, "executor">,
  inputIds: readonly string[],
): Promise<SourcedUnreadInput[]> {
  if (inputIds.length === 0) {
    return [];
  }
  return executor
    .db()
    .select(sourcedUnreadColumns)
    .from(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.id, [...inputIds]))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

export async function findSourcedWaitingInputs(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<SourcedUnreadInput[]> {
  return executor
    .db()
    .select(sourcedUnreadColumns)
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, threadId),
        isNull(juniorTurnInbox.turnId),
        isNull(juniorTurnInbox.droppedAt),
      ),
    )
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

export const TURN_SCOPED_PAYLOAD_FIELD = "turnScoped";

export function payloadWithoutTurnScoped(): SQL<Record<string, unknown>> {
  return sql`${juniorTurnInbox.payload} - ${TURN_SCOPED_PAYLOAD_FIELD}::text`;
}

export function clearTurnScopedPayloads(
  db: JuniorDatabase,
  endedTurnIds: SQLWrapper,
  handedBack: readonly string[],
) {
  return db.$with("turn_scoped_payload_clear").as(
    db
      .update(juniorTurnInbox)
      .set({ payload: payloadWithoutTurnScoped() })
      .where(
        and(
          inArray(juniorTurnInbox.turnId, endedTurnIds),
          notInArray(juniorTurnInbox.id, [...handedBack]),
          sql`${juniorTurnInbox.payload} ? ${TURN_SCOPED_PAYLOAD_FIELD}::text`,
        ),
      )
      .returning({ id: juniorTurnInbox.id }),
  );
}

export async function setUnreadInputDestination(
  { executor }: Pick<EngineContext, "executor">,
  inputIds: readonly string[],
  place: { destination: TurnDestination | null; destinationKey: string | null },
  fields: Record<string, unknown>,
): Promise<void> {
  if (inputIds.length === 0) {
    return;
  }
  await executor
    .db()
    .update(juniorTurnInbox)
    .set({
      destination: place.destination,
      destinationKey: place.destinationKey,
      payload: sql`${juniorTurnInbox.payload} || ${JSON.stringify(fields)}::jsonb`,
    })
    .where(
      and(inArray(juniorTurnInbox.id, [...inputIds]), notRead({ executor })),
    );
}

export async function dropUnreadInputs(
  { executor }: Pick<EngineContext, "executor">,
  turnIds: string[],
): Promise<void> {
  if (turnIds.length === 0) {
    return;
  }
  await executor
    .db()
    .update(juniorTurnInbox)
    .set({ droppedAt: sql`now()` })
    .where(
      and(
        inArray(juniorTurnInbox.turnId, turnIds),
        isNull(juniorTurnInbox.droppedAt),
        notRead({ executor }),
      ),
    );
}

export async function markInputsAttempted(
  { executor }: Pick<EngineContext, "executor">,
  inputIds: string[],
): Promise<void> {
  if (inputIds.length === 0) {
    return;
  }
  await executor
    .db()
    .update(juniorTurnInbox)
    .set({ attemptedAt: sql`coalesce(${juniorTurnInbox.attemptedAt}, now())` })
    .where(inArray(juniorTurnInbox.id, inputIds));
}
