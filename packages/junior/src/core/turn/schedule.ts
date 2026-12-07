// Writes the inputs of core Turns. `appendInput` stores each input that
// arrives with no Turn, and wakes the Conversation. `placeInputs` gives
// waiting inputs their Turns under the Conversation lock at each pass of the
// wake's loop, with `planPlacement` and the host's rules.
//
// After any change to a Turn, `reconcileTurn` brings the queue in line with
// the Turn's stored state. It lives here because a failed or stopped Turn
// returns its late inputs to wait, and only this file writes input rows.
// Every part of it is safe to repeat: every path in `advanceConversation`
// runs it, and each wake sends the Turn-ended messages that are not sent.
import { randomUUID } from "node:crypto";
import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type {
  AssistantMessage,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import {
  agentTurnCostUsd,
  agentTurnTotalTokens,
  type AgentTurnUsage,
  extractGenAiUsageSummary,
} from "@/core/usage";
import { withConversationEventLock } from "@/conversation-events/lock";
import { appendTurnHistory } from "@/core/history/write";
import { stepFactEvents, type StepFact } from "@/core/turn/step-facts";
import { promptHostEvents, type PromptMessage } from "@/core/prompt/assemble";
import { publishEndedTurns } from "@/core/turn/ended";
import type { EngineContext } from "@/core/engine-context";
import {
  findOpenInputKeys,
  findSourcedUnreadInputs,
  findSourcedWaitingInputs,
  findUnreadInputs,
  markInputsAttempted,
  findUnreadInputsWhere,
  findWaitingInputs,
  hasInput,
  payloadWithoutTurnScoped,
  type SourcedUnreadInput,
  type TurnInput,
  type UnreadInput,
} from "@/core/turn/inbox";
import { cancelTurns, findStoppableTurns } from "@/core/turn/cancel";
import {
  promptHistoryEntries,
  promptInputReadEvents,
  stepHistoryEntries,
} from "@/core/turn/history-entries";
import {
  createTurn,
  failTurn,
  endTurns,
  findOpenTurn,
  findOpenTurns,
  findTurn,
  holdsLease,
  LEASE_ENDED,
  supersedeTurn,
  type TurnEnd,
  type TurnFailure,
  type TurnLease,
} from "@/core/turn/state";
import {
  isPlannedNewTurn,
  planPlacement,
  type MailboxDelivery,
  type PlacementPlan,
  type PlacementRules,
} from "@/core/turn/place";
import { cancelWaits, resumeTurns } from "@/core/turn/wait-state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema/turns";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";

/**
 * Stores an input to wait for placement, then wakes its Conversation, whose
 * loop places it. A known idempotency key writes nothing, and still wakes:
 * the source retries after a send that failed after the insert. The wake's
 * key drops a second wake for the same input. It takes no lock. Call it
 * outside a transaction, so the wake reaches a worker that sees the input.
 */
export async function appendInput(
  {
    executor,
    queue,
    queueSecret,
    tracer,
  }: Pick<EngineContext, "executor" | "queue" | "queueSecret" | "tracer">,
  input: TurnInput & { delivery: MailboxDelivery },
): Promise<{ duplicate: boolean }> {
  const written = await writeInput({ executor }, input);
  await wakeForInput({ queue, queueSecret, tracer }, input);
  return written;
}

/**
 * Stores an input to wait for placement, with no wake. A known idempotency
 * key writes nothing. Call it in the transaction that makes the input true,
 * then `wakeForInput` after the commit. The sweep wakes a Conversation whose
 * wake was lost.
 */
export async function writeInput(
  { executor }: Pick<EngineContext, "executor">,
  input: TurnInput & { delivery: MailboxDelivery },
): Promise<{ duplicate: boolean }> {
  const inserted = await executor
    .db()
    .insert(juniorTurnInbox)
    .values({ ...input, id: randomUUID(), turnId: null })
    .onConflictDoNothing({
      target: [juniorTurnInbox.conversationId, juniorTurnInbox.idempotencyKey],
    })
    .returning({ id: juniorTurnInbox.id });
  return { duplicate: inserted.length === 0 };
}

/**
 * Stores an input as `writeInput` does, but only when its Conversation has
 * no open work: no Turn that is queued, running or waiting, and no input
 * that waits. A known idempotency key writes nothing. The Conversation lock
 * keeps two such writes from both finding no open work.
 */
export async function writeExclusiveInput(
  { executor }: Pick<EngineContext, "executor">,
  input: TurnInput & { delivery: MailboxDelivery },
): Promise<"written" | "duplicate" | "active"> {
  return await executor.transaction(() =>
    withConversationEventLock(executor, input.conversationId, async () => {
      if (await hasInput({ executor }, input)) return "duplicate";
      const open = await findOpenInputKeys({ executor }, input.conversationId);
      if (open.length > 0) return "active";
      await writeInput({ executor }, input);
      return "written";
    }),
  );
}

/**
 * Wakes the Conversation of an input that `writeInput` stored. The wake's
 * key drops a second wake for the same input.
 */
export async function wakeForInput(
  {
    queue,
    queueSecret,
    tracer,
  }: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  input: Pick<TurnInput, "conversationId" | "idempotencyKey">,
): Promise<void> {
  await publishWake({ queue, queueSecret, tracer }, input.conversationId, {
    idempotencyKey: `wake:${input.conversationId}:${input.idempotencyKey}`,
  });
}

/**
 * Places the Conversation's waiting inputs as the host's rules and
 * `planPlacement` decide, under the Conversation lock, then sends the
 * Turn-ended message of each queued or waiting Turn that a new Turn ended,
 * and the wake that a hold asks for. Call it outside a transaction.
 */
export async function placeInputs(
  {
    executor,
    queue,
    queueSecret,
    tracer,
    reportTurnEnded,
  }: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded"
  >,
  conversationId: string,
  rules: PlacementRules,
): Promise<void> {
  const placed = await executor.transaction(() =>
    withConversationEventLock(executor, conversationId, async () => {
      const { inputs, nowMs } = await findWaitingInputs(
        { executor },
        conversationId,
      );
      if (inputs.length === 0) {
        return undefined;
      }
      const { decisions } = await rules.decide(conversationId, inputs, {
        executor,
        nowMs,
      });
      const plan = planPlacement({
        inputs,
        decisions,
        openTurns: await findOpenTurns({ executor }, conversationId),
        endsWait: rules.endsWait,
      });
      const placedIds = new Set(plan.steps.map((step) => step.inputId));
      return {
        ...(await applyPlacement({ executor }, conversationId, plan)),
        placed: inputs.filter((input) => placedIds.has(input.inputId)),
        wakeDelayMs:
          plan.wakeAtMs === undefined ? undefined : plan.wakeAtMs - nowMs,
        wakeAtMs: plan.wakeAtMs,
      };
    }),
  );
  if (placed && (placed.dropped.length > 0 || placed.placed.length > 0)) {
    await rules.committed(conversationId, {
      dropped: placed.dropped,
      placed: placed.placed,
    });
  }
  if (placed?.ended.length) {
    await publishEndedTurns(
      { executor, queue, queueSecret, tracer, reportTurnEnded },
      conversationId,
    );
  }
  if (placed?.wakeAtMs !== undefined && placed.wakeDelayMs !== undefined) {
    // Each placement decides held inputs again, so a later wake for the same
    // time sends nothing new.
    await publishWake({ queue, queueSecret, tracer }, conversationId, {
      delayMs: Math.max(0, placed.wakeDelayMs),
      idempotencyKey: `hold:${conversationId}:${placed.wakeAtMs}`,
    });
  }
}

// Writes a plan under the Conversation lock. Returns the queued or waiting
// Turns that a new Turn ended, and the inputs it dropped.
async function applyPlacement(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  plan: PlacementPlan,
): Promise<{
  ended: string[];
  dropped: Pick<TurnInput, "payload" | "source">[];
}> {
  const db = executor.db();
  const update = (
    ids: string[],
    set: PgUpdateSetSource<typeof juniorTurnInbox>,
  ) =>
    ids.length > 0
      ? db
          .update(juniorTurnInbox)
          .set(set)
          .where(inArray(juniorTurnInbox.id, ids))
      : undefined;
  const dropped =
    plan.drop.length > 0
      ? await db
          .update(juniorTurnInbox)
          .set({ droppedAt: sql`now()`, payload: payloadWithoutTurnScoped() })
          .where(inArray(juniorTurnInbox.id, plan.drop))
          .returning({
            payload: juniorTurnInbox.payload,
            source: juniorTurnInbox.source,
          })
      : [];
  if (plan.resume) {
    await resumeTurns({ executor }, inArray(juniorTurns.id, plan.resume));
  }
  const created = new Map<string, string>();
  const ended: string[] = [];
  const turnOf = (planned: string) =>
    isPlannedNewTurn(planned) ? created.get(planned)! : planned;
  for (const step of plan.steps) {
    if ("create" in step) {
      if (step.supersede) {
        // oxlint-disable-next-line no-await-in-loop -- Each Turn must exist before a later step joins it.
        const endedNow = await supersedeTurn({ executor }, step.supersede);
        if (endedNow) {
          ended.push(step.supersede);
        }
      }
      if (step.endWaits) {
        ended.push(
          // oxlint-disable-next-line no-await-in-loop -- As above.
          ...(await cancelWaits(
            { executor },
            inArray(juniorTurns.id, step.endWaits),
          )),
        );
      }
      // oxlint-disable-next-line no-await-in-loop -- As above.
      const turn = await createTurn(
        { executor },
        { conversationId, priority: step.priority },
      );
      created.set(step.create, turn.turnId);
    }
    // oxlint-disable-next-line no-await-in-loop -- As above.
    await update([step.inputId], {
      turnId: turnOf("create" in step ? step.create : step.join),
    });
  }
  return { ended, dropped };
}

// Takes inputs of an ended Turn off it, so they wait again and the next
// placement places them. The end keeps their Turn-scoped payload. Call it
// under the Conversation lock.
async function returnInputs(
  { executor }: Pick<EngineContext, "executor">,
  inputs: Array<Pick<UnreadInput, "inputId">>,
): Promise<void> {
  if (inputs.length === 0) {
    return;
  }
  await executor
    .db()
    .update(juniorTurnInbox)
    .set({ turnId: null })
    .where(
      inArray(
        juniorTurnInbox.id,
        inputs.map((input) => input.inputId),
      ),
    );
}

// Marks waiting inputs dropped, so no placement takes them. Call it under
// the Conversation lock.
async function dropInputs(
  { executor }: Pick<EngineContext, "executor">,
  inputs: Array<Pick<UnreadInput, "inputId">>,
): Promise<void> {
  if (inputs.length === 0) {
    return;
  }
  await executor
    .db()
    .update(juniorTurnInbox)
    .set({ droppedAt: sql`now()`, payload: payloadWithoutTurnScoped() })
    .where(
      inArray(
        juniorTurnInbox.id,
        inputs.map((input) => input.inputId),
      ),
    );
}

/**
 * Drops a Conversation's waiting inputs that `where` matches, under its
 * lock, so no placement takes them. An input that a Turn took stays.
 */
export async function dropWaitingInputsWhere(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  where: SQL,
): Promise<void> {
  await executor.transaction(() =>
    withConversationEventLock(executor, conversationId, async () => {
      await executor
        .db()
        .update(juniorTurnInbox)
        .set({ droppedAt: sql`now()`, payload: payloadWithoutTurnScoped() })
        .where(
          and(
            eq(juniorTurnInbox.conversationId, conversationId),
            isNull(juniorTurnInbox.turnId),
            isNull(juniorTurnInbox.droppedAt),
            where,
          ),
        );
    }),
  );
}

/**
 * Marks a Conversation's waiting deferred inputs that `where` matches as
 * `steer`, under its lock, so the placement at the running Turn's next step
 * joins them to their author's Turn. Returns their idempotency keys.
 */
export async function steerWaitingInputsWhere(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  where: SQL,
): Promise<string[]> {
  const steered = await executor.transaction(() =>
    withConversationEventLock(executor, conversationId, async () =>
      executor
        .db()
        .update(juniorTurnInbox)
        .set({ delivery: "steer" })
        .where(
          and(
            eq(juniorTurnInbox.conversationId, conversationId),
            isNull(juniorTurnInbox.turnId),
            isNull(juniorTurnInbox.droppedAt),
            eq(juniorTurnInbox.delivery, "defer"),
            where,
          ),
        )
        .returning({ idempotencyKey: juniorTurnInbox.idempotencyKey }),
    ),
  );
  return steered.map((row) => row.idempotencyKey);
}

/**
 * Drops a Conversation's inputs that `where` matches and that no attempt
 * claimed, under its lock: each one that waits, or that an open Turn took
 * and has not claimed. It takes them off their Turn, so that Turn goes on
 * without them, and cancels a Turn that never started and keeps no input.
 * Returns the dropped inputs.
 */
export async function dropUnclaimedInputsWhere(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded" | "log"
  >,
  conversationId: string,
  where: SQL | undefined,
): Promise<SourcedUnreadInput[]> {
  const { executor } = ctx;
  const { inputs, emptied } = await executor.transaction(() =>
    withConversationEventLock(executor, conversationId, async () => {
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
      const found = await findUnreadInputsWhere(
        { executor },
        conversationId,
        and(
          where,
          isNull(juniorTurnInbox.attemptedAt),
          or(isNull(juniorTurnInbox.turnId), exists(openTurn)),
        ),
      );
      if (found.length === 0) {
        return { inputs: found, emptied: [] };
      }
      await executor
        .db()
        .update(juniorTurnInbox)
        .set({
          droppedAt: sql`now()`,
          turnId: null,
          payload: payloadWithoutTurnScoped(),
        })
        .where(
          inArray(
            juniorTurnInbox.id,
            found.map((input) => input.inputId),
          ),
        );
      return {
        inputs: found,
        emptied: await cancelEmptyTurns({ executor }, found),
      };
    }),
  );
  for (const turnId of emptied) {
    // The drop is committed, so a failed send does not fail it. The next
    // wake or the sweep sends what this could not.
    try {
      // oxlint-disable-next-line no-await-in-loop -- Few Turns empty at once.
      await reconcileTurn(ctx, turnId);
    } catch (error) {
      ctx.log.exception(error, "turn.stop.reconcile.failed", {
        "app.turn.id": turnId,
        "gen_ai.conversation.id": conversationId,
      });
    }
  }
  return inputs;
}

/**
 * Finds the Turn's unread inputs and records the attempt under the
 * Conversation lock, so a drop of unclaimed inputs
 * (`dropUnclaimedInputsWhere`) comes wholly before or after. Undefined when
 * the lease no longer holds, such as after that drop cancelled the Turn.
 */
export async function takeUnreadInputs(
  { executor }: Pick<EngineContext, "executor">,
  claim: TurnLease & { conversationId: string },
): Promise<UnreadInput[] | undefined> {
  return await executor.transaction(() =>
    withConversationEventLock(executor, claim.conversationId, async () => {
      if (!(await holdsLease({ executor }, claim))) {
        return undefined;
      }
      const unread = await findUnreadInputs({ executor }, claim.turnId);
      await markInputsAttempted(
        { executor },
        unread.map((input) => input.inputId),
      );
      return unread;
    }),
  );
}

// The end of a Turn whose every input a participant cancelled before it
// read one. Core stores the reason and does not read it.
const INPUTS_CANCELLED_END = {
  state: "cancelled",
  endReason: "inputs_cancelled",
} as const satisfies TurnEnd;

// Cancels each Turn that held one of `dropped`, read no input and now keeps
// none, so no attempt runs it with nothing to read: a queued Turn, or one
// that an attempt claimed and has not taken inputs for
// (`takeUnreadInputs`). The cancel ends that attempt's lease. Call it under
// the Conversation lock.
async function cancelEmptyTurns(
  { executor }: Pick<EngineContext, "executor">,
  dropped: readonly SourcedUnreadInput[],
): Promise<string[]> {
  const turnIds = [...new Set(dropped.flatMap((input) => input.turnId ?? []))];
  if (turnIds.length === 0) {
    return [];
  }
  const kept = executor
    .db()
    .select({ one: sql`1` })
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.turnId, juniorTurns.id),
        isNull(juniorTurnInbox.droppedAt),
      ),
    );
  return await endTurns(
    { executor },
    and(
      inArray(juniorTurns.id, turnIds),
      inArray(juniorTurns.state, ["queued", "running"]),
      notExists(kept),
    ),
    INPUTS_CANCELLED_END,
    {
      leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
      ...LEASE_ENDED,
    },
    [],
  );
}

/**
 * Ends a running Turn as failed and, in one commit, appends `prompt` and the
 * step's `messages` to history and returns inputs that came after its last
 * claim to wait; it drops the rest. A crash after the commit loses no input.
 * `discarded` is the usage of a dropped model reply. False, with no change,
 * when the lease is lost.
 */
export async function endFailedTurn(
  {
    executor,
    recordTurnEnd,
  }: Pick<EngineContext, "executor" | "recordTurnEnd">,
  lease: TurnLease & { conversationId: string; stepSeq: number },
  endReason: string,
  failure: TurnFailure,
  {
    discarded,
    prompt,
    messages,
    facts = [],
  }: {
    discarded?: AgentTurnUsage;
    /**
     * Non-empty only when the Turn fails after prompt assembly, such as on
     * the context-limit `TurnFailedError`. Saved entries are not added again.
     */
    prompt: PromptMessage[];
    /**
     * The results of a tool batch that failed the Turn. `prompt` is the
     * step's unsaved input and `messages` its tool results, so they never
     * hold the same entry.
     */
    messages: ToolResultMessage[];
    /** Facts about the Turn that its failed step leaves. */
    facts?: readonly StepFact[];
  },
): Promise<boolean> {
  return executor.transaction(() =>
    withConversationEventLock(executor, lease.conversationId, async () => {
      // Every lease change takes this lock, so the lease holds until the end.
      if (!(await holdsLease({ executor }, lease))) {
        return false;
      }
      if (prompt.length > 0 || messages.length > 0 || facts.length > 0) {
        await appendTurnHistory(
          executor,
          lease.conversationId,
          lease.turnId,
          [
            ...promptHistoryEntries(lease, prompt),
            ...stepHistoryEntries(lease, messages),
          ],
          [
            ...promptHostEvents(prompt),
            ...promptInputReadEvents(prompt),
            ...stepFactEvents(lease, facts),
          ],
        );
      }
      const leftovers = (
        await findUnreadInputs({ executor }, lease.turnId)
      ).filter((input) => input.attemptedAt === null);
      const ended = await failTurn(
        { executor },
        lease,
        endReason,
        failure,
        leftovers.map((input) => input.inputId),
        discarded,
      );
      if (!ended) {
        throw new Error(`Turn ${lease.turnId} lost its lease under the lock`);
      }
      await returnInputs({ executor }, leftovers);
      await recordTurnEnd({ executor }, lease);
      return true;
    }),
  );
}

/** The Turns that a stop cancelled, and where their unread inputs went. */
export type StoppedTurns = {
  /** The cancelled Turns, in run order. */
  turnIds: string[];
  /** The cancelled Turns that were waiting. */
  waitingTurnIds: string[];
  /**
   * Unread inputs that the stop dropped. A stopped Turn's stay on it, and
   * waiting ones are marked dropped.
   */
  dropped: SourcedUnreadInput[];
  /** Unread inputs that wait for the next placement. */
  returned: SourcedUnreadInput[];
};

/** Which waiting and unread inputs a stop keeps, moves or drops. */
export type StopTurnsOptions = {
  sentAtOrBeforeMs?: number | undefined;
  canMove: (input: SourcedUnreadInput) => boolean;
  keepWaiting: (input: SourcedUnreadInput) => boolean;
  /**
   * Host writes that must commit with the stop, because a retry finds no
   * dropped input to write them for.
   */
  inTransaction?: (
    stopped: Pick<StoppedTurns, "turnIds" | "dropped">,
  ) => Promise<void>;
};

/** A committed stop, before `settleStoppedTurns` wakes its Conversation. */
export type UnsettledStop = StoppedTurns & { keptAny: boolean };

/**
 * Stops a Conversation's work by sent time, in one commit under the lock.
 * Open Turns cancel. Inputs sent after `sentAtOrBeforeMs` that `canMove`
 * accepts wait; waiting ones and unread ones that no attempt took, that
 * `keepWaiting` accepts, stay, in neither list; the rest drop. Then it wakes.
 */
export async function stopTurns(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded" | "log"
  >,
  conversationId: string,
  options: StopTurnsOptions,
): Promise<StoppedTurns> {
  const stopped = await ctx.executor.transaction(() =>
    stopTurnsInTransaction(ctx, conversationId, options),
  );
  return await settleStoppedTurns(ctx, conversationId, stopped);
}

/**
 * The writes of `stopTurns`, for a host that commits them with its own
 * writes. Call `settleStoppedTurns` after the commit.
 */
export async function stopTurnsInTransaction(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  { sentAtOrBeforeMs, canMove, keepWaiting, inTransaction }: StopTurnsOptions,
): Promise<UnsettledStop> {
  const afterCutoff = (input: SourcedUnreadInput) =>
    sentAtOrBeforeMs !== undefined &&
    input.sentAt.getTime() > sentAtOrBeforeMs &&
    canMove(input);
  return await withConversationEventLock(executor, conversationId, async () => {
    const waiting = await findSourcedWaitingInputs(
      { executor },
      conversationId,
    );
    const open = await findStoppableTurns({ executor }, conversationId);
    const turnIds = open.map((turn) => turn.turnId);
    const unread: SourcedUnreadInput[] = [];
    for (const turnId of turnIds) {
      // oxlint-disable-next-line no-await-in-loop -- Few Turns stop at once.
      unread.push(...(await findSourcedUnreadInputs({ executor }, turnId)));
    }
    // An unread input that no attempt took is as good as waiting, so an
    // input in a Turn that never started stays as a waiting one does.
    const kept = [
      ...waiting,
      ...unread.filter((input) => input.attemptedAt === null),
    ].filter((input) => !afterCutoff(input) && keepWaiting(input));
    const stays = (input: SourcedUnreadInput) =>
      kept.includes(input) || afterCutoff(input);
    const handedBack = unread.filter(stays);
    await cancelTurns(
      { executor },
      turnIds,
      handedBack.map((input) => input.inputId),
    );
    await returnInputs({ executor }, handedBack);
    await dropInputs(
      { executor },
      waiting.filter((input) => !stays(input)),
    );
    const all = [...unread, ...waiting];
    const dropped = all.filter((input) => !stays(input));
    await inTransaction?.({ turnIds, dropped });
    return {
      turnIds,
      waitingTurnIds: open
        .filter((turn) => turn.state === "waiting")
        .map((turn) => turn.turnId),
      dropped,
      returned: all.filter(afterCutoff),
      keptAny: kept.length > 0,
    };
  });
}

/**
 * Sends what a committed stop owes the queue: the stopped Turns' ends, and a
 * wake for the inputs that stay waiting.
 */
export async function settleStoppedTurns(
  {
    executor,
    queue,
    queueSecret,
    tracer,
    reportTurnEnded,
    log,
  }: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded" | "log"
  >,
  conversationId: string,
  stopped: UnsettledStop,
): Promise<StoppedTurns> {
  for (const turnId of stopped.turnIds) {
    // The stop is committed, so a failed send does not fail it, and the
    // caller still gets the input it dropped. The next wake or the sweep
    // (`sweep.ts`) sends what this could not.
    try {
      // oxlint-disable-next-line no-await-in-loop -- Few Turns stop at once.
      await reconcileTurn(
        { executor, queue, queueSecret, tracer, reportTurnEnded },
        turnId,
      );
    } catch (error) {
      log.exception(error, "turn.stop.reconcile.failed", {
        "app.turn.id": turnId,
        "gen_ai.conversation.id": conversationId,
      });
    }
  }
  // With no stopped Turn to reconcile, nothing else wakes the inputs that
  // stay waiting.
  const { keptAny, ...result } = stopped;
  if (result.turnIds.length === 0 && (keptAny || result.returned.length > 0)) {
    try {
      await publishWake({ queue, queueSecret, tracer }, conversationId);
    } catch (error) {
      log.exception(error, "turn.stop.wake.failed", {
        "gen_ai.conversation.id": conversationId,
      });
    }
  }
  return result;
}

/**
 * Brings the queue in line with this Turn's stored state, so it is safe to
 * repeat: it wakes the Conversation unless a Turn runs, then, if the Turn
 * ended, sends the unsent Turn-ended messages, so a failed send leaves a
 * wake. `wake: false` leaves the wake out, for the wake's own loop. Call it
 * after its commit, outside a transaction.
 */
export async function reconcileTurn(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded"
  >,
  turnId: string,
  { wake = true }: { wake?: boolean } = {},
): Promise<void> {
  const { executor, queue, queueSecret, tracer } = ctx;
  const turn = await findTurn({ executor }, turnId);
  if (!turn) {
    return;
  }
  if (wake) {
    const openTurn = await findOpenTurn({ executor }, turn.conversationId);
    // A running Turn's worker places the waiting inputs at its next pass.
    if (openTurn?.state !== "running") {
      await publishWake({ queue, queueSecret, tracer }, turn.conversationId);
    }
  }
  if (turn.endedAt) {
    await publishEndedTurns(ctx, turn.conversationId);
  }
}

/**
 * The usage of a dropped reply, which the provider may have billed, such as
 * a stream that failed after its input tokens were counted. Undefined for an
 * error response, which has a usage of zeros.
 */
export function billedUsage(
  reply: AssistantMessage,
): AgentTurnUsage | undefined {
  const usage = extractGenAiUsageSummary(reply);
  return (agentTurnTotalTokens(usage) ?? 0) > 0 ||
    (agentTurnCostUsd(usage) ?? 0) > 0
    ? usage
    : undefined;
}
