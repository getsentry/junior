// The inputs of a Turn. Each input row carries its Turn from the time it is
// written, and its idempotency key is unique in the Conversation. An input is
// read once the Conversation history has its event, keyed `inbox:<row id>`.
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

/**
 * Something that arrived in a Conversation for Junior to act on. It waits in
 * the inbox until a Turn reads it, and each input belongs to exactly one Turn.
 * This type is the row before the scheduler sets its `turnId`.
 */
export type TurnInput = {
  conversationId: string;
  /**
   * Who sent the input, or null when the sender has no Identity. Core stores
   * it and does not read it.
   */
  actorIdentityId: string | null;
  /** Where the input came from. Core stores it and does not read it. */
  source: TurnSource;
  /**
   * Which inputs may share a Turn. The host builds it and core only compares
   * it: an input joins a Turn only when the Turn's inputs have the same key.
   */
  groupKey: string;
  /**
   * Where the answer to the input goes, or null when the Conversation history
   * is the only answer. The code that sends the input decides it. Core
   * stores it and does not read it.
   */
  destination: TurnDestination | null;
  /**
   * The host's key for the exact place that `destination` names, such as one
   * thread, set whenever `destination` is. Core copies it to the outbox rows
   * and does not read it.
   */
  destinationKey: string | null;
  payload: Record<string, unknown>;
  /**
   * The same key on every delivery of this input, so a redelivery writes
   * nothing. The Source gives it, for example a platform's message id or
   * the `idempotencyKey` that a client sends with a message.
   */
  idempotencyKey: string;
  sentAt: Date;
  traceContext?: TurnInputTraceContext;
};

/**
 * Finds the Turn of the input that has this idempotency key in the
 * Conversation. Undefined when no such input exists.
 */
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

/** Whether the Conversation has an input with this idempotency key. */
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

/**
 * Finds the inputs of a Conversation that wait for a Turn and did not drop,
 * in sent order. The idempotency key breaks ties. `nowMs` is the database's
 * time of the read, so the time an input arrived and the time placement
 * decides share one clock.
 */
export async function findWaitingInputs(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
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
        eq(juniorTurnInbox.conversationId, conversationId),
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
    // With no inputs, placement decides nothing, so no clock matters.
    nowMs: rows[0]?.nowMs ?? Date.now(),
  };
}

/**
 * Whether the Conversation in `conversationId` has work that has not ended:
 * a Turn that is queued, running or waiting, or an input that waits for a
 * Turn and did not drop. A read selects it as a column.
 */
export function hasOpenWorkSql(conversationId: AnyColumn): SQL<boolean> {
  return sql<boolean>`(exists (select 1 from ${juniorTurns} where ${and(
    eq(juniorTurns.conversationId, conversationId),
    inArray(juniorTurns.state, ["queued", "running", "waiting"]),
  )}) or exists (select 1 from ${juniorTurnInbox} where ${and(
    eq(juniorTurnInbox.conversationId, conversationId),
    isNull(juniorTurnInbox.turnId),
    isNull(juniorTurnInbox.droppedAt),
  )}))`;
}

/**
 * Finds the idempotency keys of a Conversation's inputs whose work has not
 * ended: each one that waits for a Turn and did not drop, and each one of a
 * Turn that is queued, running or waiting.
 */
export async function findOpenInputKeys(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<string[]> {
  const rows = await executor
    .db()
    .select({ idempotencyKey: juniorTurnInbox.idempotencyKey })
    .from(juniorTurnInbox)
    .leftJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
    .where(
      and(
        eq(juniorTurnInbox.conversationId, conversationId),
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

/**
 * Finds Conversations with an input that waited `staleMs` with no Turn,
 * while no Turn is open to place it when the Turn ends and none ended
 * in the last `staleMs`, whose wake can still be on its way. A wake for such
 * a Conversation was lost.
 */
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

// A Turn's inputs, in the order placement wrote them.
const firstPlacedInput = [
  asc(juniorTurnInbox.createdAt),
  asc(juniorTurnInbox.id),
];

/**
 * Finds where a Turn's answer goes: the Destination of its first input.
 * Null when the Turn answers only in the Conversation history.
 */
export async function findTurnDestination(
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<TurnDestination | null> {
  return (await findTurnPlace(engineCtx, turnId))?.destination ?? null;
}

/**
 * Finds the Turn's Destination with the host's key for it. Null when the Turn
 * answers only in the Conversation history.
 */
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
  // A check on the inbox keeps every new row's key, and a migration keyed
  // the older rows.
  if (input.destinationKey === null) {
    throw new Error(`Turn ${turnId} has a Destination with no key`);
  }
  return {
    destination: input.destination,
    destinationKey: input.destinationKey,
  };
}

/**
 * Finds what started a Turn: the Source of its first input. Undefined when
 * the Turn has no input.
 */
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

/**
 * Finds who a Turn acts for: the sender of its first input. Undefined when
 * the Turn has no input, or its sender has no Identity.
 */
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

/** An input of a Turn, whether the history has read it or not. */
export type TurnInputRecord = Pick<
  TurnInput,
  "idempotencyKey" | "payload" | "source"
> & {
  inputId: string;
};

/** Finds every input of a Turn, oldest first. */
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

/** An input of a Turn that no history event has read yet. */
export type UnreadInput = Pick<
  TurnInput,
  "actorIdentityId" | "groupKey" | "payload" | "sentAt" | "source"
> & {
  inputId: string;
  traceContext: TurnInputTraceContext | null;
  /** When an attempt of the Turn first claimed it with the input unread. */
  attemptedAt: Date | null;
};

/**
 * Finds the Sources of a Turn's inputs that the history read before the
 * event at `seq`, in sent order.
 */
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
        eq(juniorThreadEvents.conversationId, juniorTurnInbox.conversationId),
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

/**
 * The inputs of a Conversation's failed Turns that no history event read:
 * the Turn failed before it saved a model request with them.
 */
export async function findFailedUnreadInputs(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<Array<{ inputId: string; payload: unknown }>> {
  return await executor
    .db()
    .select({ inputId: juniorTurnInbox.id, payload: juniorTurnInbox.payload })
    .from(juniorTurnInbox)
    .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
    .where(
      and(
        eq(juniorTurnInbox.conversationId, conversationId),
        eq(juniorTurns.state, "failed"),
        isNull(juniorTurnInbox.droppedAt),
        notRead({ executor }),
      ),
    );
}

/** The idempotency key of the history event that reads an input. */
export function inputEventKey(inputId: string): string {
  return `${INPUT_EVENT_KEY_PREFIX}${inputId}`;
}

// Matches the rows that no history event has read.
function notRead({ executor }: Pick<EngineContext, "executor">) {
  const readEvent = executor
    .db()
    .select({ one: sql`1` })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, juniorTurnInbox.conversationId),
        eq(
          juniorThreadEvents.idempotencyKey,
          sql`${INPUT_EVENT_KEY_PREFIX}::text || ${juniorTurnInbox.id}::text`,
        ),
      ),
    );
  return notExists(readEvent);
}

/**
 * Sets `fields` in the payload of a stored input that did not drop and that
 * no attempt has claimed, when `where` matches its row. Its other fields
 * stay. A source that sends one input twice uses it to keep the content
 * that only the later copy has.
 */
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
        // An attempt builds its prompt before the event that reads it.
        isNull(juniorTurnInbox.attemptedAt),
        notRead({ executor }),
        where,
      ),
    );
}

// Matches the rows that a Turn still reads: each one that did not drop, that
// no history event has read, and that waits or belongs to an open Turn. A
// Turn that ended never reads the inputs left on it, such as a stopped or
// superseded Turn's, so none of them is pending.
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

// Matches the rows of a Turn that no history event has read.
function unreadOf(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
) {
  return and(eq(juniorTurnInbox.turnId, turnId), notRead({ executor }));
}

/**
 * Whether a Conversation has an input that `where` matches and that a Turn
 * still reads: it did not drop, no history event read it, and it waits, is
 * held, or belongs to an open Turn.
 */
export async function hasUnreadInput(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  where: SQL,
): Promise<boolean> {
  const rows = await executor
    .db()
    .select({ one: sql`1` })
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, conversationId),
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

// An unread input's columns with its key, delivery, and when the scheduler
// wrote it.
const sourcedUnreadColumns = {
  ...unreadColumns,
  delivery: juniorTurnInbox.delivery,
  destination: juniorTurnInbox.destination,
  turnId: juniorTurnInbox.turnId,
  idempotencyKey: juniorTurnInbox.idempotencyKey,
  receivedAt: juniorTurnInbox.createdAt,
};

/**
 * Finds a Conversation's inputs that `where` matches and that a Turn still
 * reads, oldest first: each one that did not drop, that no history event
 * read, and that waits, is held, or belongs to an open Turn.
 */
export async function findUnreadInputsWhere(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  where?: SQL,
): Promise<SourcedUnreadInput[]> {
  return executor
    .db()
    .select(sourcedUnreadColumns)
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, conversationId),
        awaitsRead({ executor }),
        where,
      ),
    )
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

/** Finds the inputs of a Turn that the history has not read, oldest first. */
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

/**
 * An unread input with its key and when it arrived, so the host can say
 * which input a stop dropped.
 */
export type SourcedUnreadInput = UnreadInput &
  Pick<TurnInput, "destination" | "idempotencyKey"> & {
    delivery: MailboxDelivery;
    /** The Turn that took it, if one did. */
    turnId: string | null;
    /** When the scheduler wrote the input. */
    receivedAt: Date;
  };

/** Finds the unread inputs of a Turn, oldest first, with their stop fields. */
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

/** Finds inputs by id with their Sources, in sent order, dropped or not. */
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

/**
 * Finds the inputs of a Conversation that wait for a Turn, oldest first, so
 * a stop can drop them by sent time.
 */
export async function findSourcedWaitingInputs(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<SourcedUnreadInput[]> {
  return executor
    .db()
    .select(sourcedUnreadColumns)
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, conversationId),
        isNull(juniorTurnInbox.turnId),
        isNull(juniorTurnInbox.droppedAt),
      ),
    )
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
}

/**
 * The payload field that lives only while its input waits for a Turn or
 * belongs to an open one. The commit that ends the Turn or drops the input
 * removes it, so a host can keep a short-lived secret there. An input that
 * returns to wait after its Turn ends keeps it.
 */
export const TURN_SCOPED_PAYLOAD_FIELD = "turnScoped";

/** An input's payload without its Turn-scoped field, for an update's set. */
export function payloadWithoutTurnScoped(): SQL<Record<string, unknown>> {
  return sql`${juniorTurnInbox.payload} - ${TURN_SCOPED_PAYLOAD_FIELD}::text`;
}

/**
 * Removes the Turn-scoped payload field of the inputs of the ended Turns that
 * `endedTurnIds` selects, except the inputs in `handedBack`, which return to
 * wait. It is a CTE, so the clear runs in the statement that ends the Turns.
 */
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

/**
 * Sets the Destination of unread inputs and merges `fields` into their
 * payloads, such as when the host reads where an input answers again as its
 * Turn starts. A read input keeps its own.
 */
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

/**
 * Drops the unread inputs of Turns that ended while they waited. Only a Turn
 * that waits before its request has any, and nothing answers them. Call it
 * under the Conversation lock.
 */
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

/**
 * Records that an attempt of the Turn claimed it with these inputs unread.
 * The first attempt keeps its time. It does not mark the inputs read.
 */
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
