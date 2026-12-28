import { randomUUID } from "node:crypto";
import {
  and,
  eq,
  inArray,
  isNull,
  notExists,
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
} from "@/usage";
import { withThreadEventLock } from "@/thread-events/lock";
import { appendTurnHistory } from "@/core/history/write";
import { stepFactEvents, type StepFact } from "@/core/turn/step-facts";
import { promptHostEvents, type PromptMessage } from "@/core/prompt/assemble";
import { publishEndedTurns } from "@/core/turn/ended";
import {
  takenInputMessages,
  writeInputMessages,
} from "@/core/turn/input-messages";
import {
  startsTurn,
  writeTurnStarted,
  type TurnStartFacts,
} from "@/core/turn/started";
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
  type PlacementPlan,
  type PlacementRules,
} from "@/core/turn/place";
import type { MailboxDelivery } from "@/db/schema/turn-inbox";
import { cancelWaits, resumeTurns } from "@/core/turn/wait-state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema/turns";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";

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

export async function writeInput(
  { executor }: Pick<EngineContext, "executor">,
  input: TurnInput & { delivery: MailboxDelivery },
): Promise<{ duplicate: boolean }> {
  const inserted = await executor
    .db()
    .insert(juniorTurnInbox)
    .values({ ...input, id: randomUUID(), turnId: null })
    .onConflictDoNothing({
      target: [juniorTurnInbox.threadId, juniorTurnInbox.idempotencyKey],
    })
    .returning({ id: juniorTurnInbox.id });
  return { duplicate: inserted.length === 0 };
}

export async function writeExclusiveInput(
  { executor }: Pick<EngineContext, "executor">,
  input: TurnInput & { delivery: MailboxDelivery },
): Promise<"written" | "duplicate" | "active"> {
  return await executor.transaction(() =>
    withThreadEventLock(executor, input.threadId, async () => {
      if (await hasInput({ executor }, input)) return "duplicate";
      const open = await findOpenInputKeys({ executor }, input.threadId);
      if (open.length > 0) return "active";
      await writeInput({ executor }, input);
      return "written";
    }),
  );
}

export async function wakeForInput(
  {
    queue,
    queueSecret,
    tracer,
  }: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  input: Pick<TurnInput, "threadId" | "idempotencyKey">,
): Promise<void> {
  await publishWake({ queue, queueSecret, tracer }, input.threadId, {
    idempotencyKey: `wake:${input.threadId}:${input.idempotencyKey}`,
  });
}

export async function placeInputs(
  {
    executor,
    queue,
    queueSecret,
    tracer,
    reportTurnEnded,
    recordTurnsChanged,
  }: Pick<
    EngineContext,
    | "executor"
    | "queue"
    | "queueSecret"
    | "tracer"
    | "reportTurnEnded"
    | "recordTurnsChanged"
  >,
  threadId: string,
  rules: PlacementRules,
): Promise<void> {
  const placed = await executor.transaction(() =>
    withThreadEventLock(executor, threadId, async () => {
      const { inputs, nowMs } = await findWaitingInputs({ executor }, threadId);
      if (inputs.length === 0) {
        return undefined;
      }
      const { decisions } = await rules.decide(threadId, inputs, {
        executor,
        nowMs,
      });
      const plan = planPlacement({
        inputs,
        decisions,
        openTurns: await findOpenTurns({ executor }, threadId),
        endsWait: rules.endsWait,
      });
      const placedIds = new Set(plan.steps.map((step) => step.inputId));
      const applied = await applyPlacement({ executor }, threadId, plan);
      if (plan.steps.length > 0 || plan.resume) {
        await recordTurnsChanged({ executor }, threadId);
      }
      return {
        ...applied,
        placed: inputs.filter((input) => placedIds.has(input.inputId)),
        wakeDelayMs:
          plan.wakeAtMs === undefined ? undefined : plan.wakeAtMs - nowMs,
        wakeAtMs: plan.wakeAtMs,
      };
    }),
  );
  if (placed && (placed.dropped.length > 0 || placed.placed.length > 0)) {
    await rules.committed(threadId, {
      dropped: placed.dropped,
      placed: placed.placed,
    });
  }
  if (placed?.ended.length) {
    await publishEndedTurns(
      { executor, queue, queueSecret, tracer, reportTurnEnded },
      threadId,
    );
  }
  if (placed?.wakeAtMs !== undefined && placed.wakeDelayMs !== undefined) {
    await publishWake({ queue, queueSecret, tracer }, threadId, {
      delayMs: Math.max(0, placed.wakeDelayMs),
      idempotencyKey: `hold:${threadId}:${placed.wakeAtMs}`,
    });
  }
}

async function applyPlacement(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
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
        { threadId, priority: step.priority },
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

export async function dropWaitingInputsWhere(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  where: SQL,
): Promise<void> {
  await executor.transaction(() =>
    withThreadEventLock(executor, threadId, async () => {
      await executor
        .db()
        .update(juniorTurnInbox)
        .set({ droppedAt: sql`now()`, payload: payloadWithoutTurnScoped() })
        .where(
          and(
            eq(juniorTurnInbox.threadId, threadId),
            isNull(juniorTurnInbox.turnId),
            isNull(juniorTurnInbox.droppedAt),
            where,
          ),
        );
    }),
  );
}

export async function steerWaitingInputsWhere(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  where: SQL,
): Promise<string[]> {
  const steered = await executor.transaction(() =>
    withThreadEventLock(executor, threadId, async () =>
      executor
        .db()
        .update(juniorTurnInbox)
        .set({ delivery: "steer" })
        .where(
          and(
            eq(juniorTurnInbox.threadId, threadId),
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

export async function dropUnclaimedInputsWhere(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded" | "log"
  >,
  threadId: string,
  where: SQL | undefined,
): Promise<SourcedUnreadInput[]> {
  const { executor } = ctx;
  const { inputs, emptied } = await executor.transaction(() =>
    withThreadEventLock(executor, threadId, async () => {
      const found = await findUnreadInputsWhere(
        { executor },
        threadId,
        and(where, isNull(juniorTurnInbox.attemptedAt)),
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
    try {
      // oxlint-disable-next-line no-await-in-loop -- Few Turns empty at once.
      await reconcileTurn(ctx, turnId);
    } catch (error) {
      ctx.log.exception(error, "turn.stop.reconcile.failed", {
        "app.turn.id": turnId,
        "gen_ai.conversation.id": threadId,
      });
    }
  }
  return inputs;
}

export async function takeUnreadInputs(
  {
    executor,
    recordInputsTaken,
  }: Pick<EngineContext, "executor" | "recordInputsTaken">,
  claim: TurnLease & { threadId: string },
  {
    inputIds,
    startFacts,
  }: {
    inputIds: ReadonlySet<string>;
    startFacts?: TurnStartFacts | undefined;
  },
): Promise<UnreadInput[] | undefined> {
  return await executor.transaction(() =>
    withThreadEventLock(executor, claim.threadId, async () => {
      if (!(await holdsLease({ executor }, claim))) {
        return undefined;
      }
      const waiting = await findUnreadInputs({ executor }, claim.turnId);
      const unread = waiting.filter((input) => inputIds.has(input.inputId));
      const first =
        unread.length > 0 &&
        (await startsTurn({ executor }, claim.turnId, waiting));
      await markInputsAttempted(
        { executor },
        unread.map((input) => input.inputId),
      );
      const messages = startFacts
        ? takenInputMessages(unread, startFacts.legacyInputMessages)
        : [];
      await writeInputMessages(
        { executor, recordInputsTaken },
        claim,
        messages,
        first,
      );
      if (startFacts !== undefined && first) {
        await writeTurnStarted({ executor }, claim, messages);
      }
      return unread;
    }),
  );
}

const INPUTS_CANCELLED_END = {
  state: "cancelled",
  endReason: "inputs_cancelled",
} as const satisfies TurnEnd;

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

export async function endFailedTurn(
  {
    executor,
    recordTurnEnd,
  }: Pick<EngineContext, "executor" | "recordTurnEnd">,
  lease: TurnLease & { threadId: string; stepSeq: number },
  endReason: string,
  failure: TurnFailure,
  {
    discarded,
    prompt,
    messages,
    facts = [],
  }: {
    discarded?: AgentTurnUsage;
    prompt: PromptMessage[];
    messages: ToolResultMessage[];
    facts?: readonly StepFact[];
  },
): Promise<boolean> {
  return executor.transaction(() =>
    withThreadEventLock(executor, lease.threadId, async () => {
      if (!(await holdsLease({ executor }, lease))) {
        return false;
      }
      if (prompt.length > 0 || messages.length > 0 || facts.length > 0) {
        await appendTurnHistory(
          executor,
          lease.threadId,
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

export type StoppedTurns = {
  turnIds: string[];
  waitingTurnIds: string[];
  dropped: SourcedUnreadInput[];
  returned: SourcedUnreadInput[];
};

export type StopTurnsOptions = {
  sentAtOrBeforeMs?: number | undefined;
  canMove: (input: SourcedUnreadInput) => boolean;
  keepWaiting: (input: SourcedUnreadInput) => boolean;
  inTransaction?: (
    stopped: Pick<StoppedTurns, "turnIds" | "dropped">,
  ) => Promise<void>;
};

export type UnsettledStop = StoppedTurns & { keptAny: boolean };

export async function stopTurns(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded" | "log"
  >,
  threadId: string,
  options: StopTurnsOptions,
): Promise<StoppedTurns> {
  const stopped = await ctx.executor.transaction(() =>
    stopTurnsInTransaction(ctx, threadId, options),
  );
  return await settleStoppedTurns(ctx, threadId, stopped);
}

export async function stopTurnsInTransaction(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  { sentAtOrBeforeMs, canMove, keepWaiting, inTransaction }: StopTurnsOptions,
): Promise<UnsettledStop> {
  const afterCutoff = (input: SourcedUnreadInput) =>
    sentAtOrBeforeMs !== undefined &&
    input.sentAt.getTime() > sentAtOrBeforeMs &&
    canMove(input);
  return await withThreadEventLock(executor, threadId, async () => {
    const waiting = await findSourcedWaitingInputs({ executor }, threadId);
    const open = await findStoppableTurns({ executor }, threadId);
    const turnIds = open.map((turn) => turn.turnId);
    const unread: SourcedUnreadInput[] = [];
    for (const turnId of turnIds) {
      // oxlint-disable-next-line no-await-in-loop -- Few Turns stop at once.
      unread.push(...(await findSourcedUnreadInputs({ executor }, turnId)));
    }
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
  threadId: string,
  stopped: UnsettledStop,
): Promise<StoppedTurns> {
  for (const turnId of stopped.turnIds) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- Few Turns stop at once.
      await reconcileTurn(
        { executor, queue, queueSecret, tracer, reportTurnEnded },
        turnId,
      );
    } catch (error) {
      log.exception(error, "turn.stop.reconcile.failed", {
        "app.turn.id": turnId,
        "gen_ai.conversation.id": threadId,
      });
    }
  }
  const { keptAny, ...result } = stopped;
  if (result.turnIds.length === 0 && (keptAny || result.returned.length > 0)) {
    try {
      await publishWake({ queue, queueSecret, tracer }, threadId);
    } catch (error) {
      log.exception(error, "turn.stop.wake.failed", {
        "gen_ai.conversation.id": threadId,
      });
    }
  }
  return result;
}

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
    const openTurn = await findOpenTurn({ executor }, turn.threadId);
    if (openTurn?.state !== "running") {
      await publishWake({ queue, queueSecret, tracer }, turn.threadId);
    }
  }
  if (turn.endedAt) {
    await publishEndedTurns(ctx, turn.threadId);
  }
}

export function billedUsage(
  reply: AssistantMessage,
): AgentTurnUsage | undefined {
  const usage = extractGenAiUsageSummary(reply);
  return (agentTurnTotalTokens(usage) ?? 0) > 0 ||
    (agentTurnCostUsd(usage) ?? 0) > 0
    ? usage
    : undefined;
}
