// Schedules each input that arrives into a Turn. It writes the input once,
// already with its Turn, under the Conversation lock, and wakes the
// Conversation only after that transaction commits. A wake published before
// the commit can reach a worker that does not see the Turn yet: it finds
// nothing to claim, the wake is acknowledged, and the Turn never runs.
// `assignTurn` picks which Turn takes the input.
//
// After any change to a Turn, `reconcileTurn` brings the queue in line with
// the Turn's stored state. It lives here because a failed or stopped Turn
// returns its late inputs to wait, and only this file writes input rows.
// Every part of it is safe to repeat: every path in `advanceConversation`
// runs it, and a redelivered wake runs `resendTurnsEnded`.
import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { logException } from "@/chat/logging";
import type { AgentTurnUsage } from "@/chat/usage";
import { withConversationEventLock } from "@/conversation-events/lock";
import { publishTurnEnded } from "@/core/turn/ended";
import type { EngineContext } from "@/core/engine-context";
import {
  findInputTurn,
  hasInput,
  findSourcedUnreadInputs,
  findSourcedWaitingInputs,
  findUnreadInputs,
  findWaitingInputs,
  type SourcedUnreadInput,
  type TurnInput,
  type UnreadInput,
} from "@/core/turn/inbox";
import {
  cancelTurns,
  createTurn,
  failTurn,
  findOpenTurn,
  findOpenTurns,
  findTurn,
  findTurnsEndedSince,
  supersedeTurn,
  type TurnFailure,
  type TurnLease,
} from "@/core/turn/state";
import {
  assignTurn,
  isPlannedNewTurn,
  planPlacement,
  type MailboxDelivery,
  type PlacementPlan,
  type PlacementRules,
} from "@/core/turn/place";
import { publishWake } from "@/core/turn/wake";
import { juniorTurnInbox } from "@/db/schema";

/**
 * The Turn an input went to, and whether it created the Turn or was known.
 * A known input that waits, or dropped, has no Turn.
 */
type ScheduleResult = {
  turnId: string | undefined;
  created: boolean;
  duplicate: boolean;
};

/** An input that the caller's `admit` refused. Nothing was written. */
type Refused = { refused: true };

type Placement = ScheduleResult & {
  publish: boolean;
  /** A queued Turn that the input superseded, which ended now. */
  ended?: string;
};

// Not exported: scheduleInput is the only writer, so every input row is
// written under the Conversation lock.
async function addInput(
  { executor }: Pick<EngineContext, "executor">,
  input: TurnInput & { delivery: MailboxDelivery; turnId: string },
): Promise<void> {
  await executor
    .db()
    .insert(juniorTurnInbox)
    .values({ ...input, id: randomUUID() });
}

async function placeInput(
  { executor }: Pick<EngineContext, "executor">,
  { startDelayMs, ...input }: ScheduledInput,
): Promise<Placement> {
  const existing = await findInputTurn({ executor }, input);
  if (existing) {
    // The source retries after a publish that failed after the commit. The
    // Turn then waits queued with no wake, so publish it again. A second
    // wake is safe: its claim finds the Turn already taken.
    return {
      turnId: existing.turnId,
      created: false,
      duplicate: true,
      publish: existing.state === "queued",
    };
  }
  if (await hasInput({ executor }, input)) {
    // A stop or a failed Turn returned the input to wait, or dropped it.
    // The wake's placement places a waiting one.
    return {
      turnId: undefined,
      created: false,
      duplicate: true,
      publish: true,
    };
  }
  const openTurns = await findOpenTurns({ executor }, input.conversationId);
  const choice = assignTurn(input, openTurns);
  if ("join" in choice) {
    const { turnId } = choice.join;
    await addInput({ executor }, { ...input, turnId });
    return { turnId, created: false, duplicate: false, publish: false };
  }
  const ended =
    choice.supersede &&
    (await supersedeTurn({ executor }, choice.supersede.turnId))
      ? choice.supersede.turnId
      : undefined;
  const turn = await createTurn(
    { executor },
    {
      conversationId: input.conversationId,
      priority: choice.create.priority,
      // Only a Turn that is next gets the delayed wake, so only it waits.
      startDelayMs: openTurns.length === 0 ? startDelayMs : undefined,
    },
  );
  await addInput({ executor }, { ...input, turnId: turn.turnId });
  // A Turn behind another one gets its wake from `reconcileTurn` when the
  // Turn before it ends. A Turn that supersedes one is next as soon as the
  // superseded Turn ends, which may be now.
  return {
    turnId: turn.turnId,
    created: true,
    duplicate: false,
    publish: openTurns.length === 0 || choice.supersede !== undefined,
    ended,
  };
}

type ScheduledInput = TurnInput & {
  delivery: MailboxDelivery;
  startDelayMs?: number | undefined;
};

/**
 * Puts an input into the Turn that `assignTurn` picks, then publishes what
 * the placement calls for, such as the end of a Turn it superseded. A known
 * idempotency key writes nothing. Call it outside a transaction, so a publish
 * error leaves the input stored. `startDelayMs` holds a Turn that the input
 * creates when no Turn is open: no claim takes it before then, and its wake
 * comes then.
 */
export async function scheduleInput(
  ctx: Pick<EngineContext, "executor" | "queue">,
  input: ScheduledInput,
): Promise<ScheduleResult>;
export async function scheduleInput(
  ctx: Pick<EngineContext, "executor" | "queue">,
  input: ScheduledInput,
  options: {
    /** Runs under the Conversation lock first. False writes nothing. */
    admit: () => Promise<boolean>;
  },
): Promise<ScheduleResult | Refused>;
export async function scheduleInput(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  input: ScheduledInput,
  options: { admit?: () => Promise<boolean> } = {},
): Promise<ScheduleResult | Refused> {
  const placement = await withConversationEventLock(
    executor,
    input.conversationId,
    async () =>
      options.admit && !(await options.admit())
        ? undefined
        : placeInput({ executor }, input),
  );
  if (!placement) {
    return { refused: true };
  }
  if (placement.ended) {
    await publishTurnEnded(
      { queue },
      { conversationId: input.conversationId, turnId: placement.ended },
    );
  }
  if (placement.publish) {
    await publishWake(
      { queue },
      input.conversationId,
      input.startDelayMs ? { delayMs: input.startDelayMs } : {},
    );
  }
  return {
    turnId: placement.turnId,
    created: placement.created,
    duplicate: placement.duplicate,
  };
}

/**
 * Places the Conversation's waiting inputs as the host's rules and
 * `planPlacement` decide, under the Conversation lock, then sends the
 * Turn-ended message of each queued Turn that a supersede ended, and the wake
 * that a hold asks for. Call it outside a transaction.
 */
export async function placeInputs(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  conversationId: string,
  rules: PlacementRules,
): Promise<void> {
  const placed = await executor.transaction(() =>
    withConversationEventLock(executor, conversationId, async () => {
      const inputs = await findWaitingInputs({ executor }, conversationId);
      if (inputs.length === 0) {
        return undefined;
      }
      const { decisions, carry } = await rules.decide(conversationId, inputs);
      const plan = planPlacement({
        inputs,
        decisions,
        carry,
        openTurns: await findOpenTurns({ executor }, conversationId),
      });
      return {
        ended: await applyPlacement({ executor }, conversationId, plan),
        wakeAtMs: plan.wakeAtMs,
      };
    }),
  );
  for (const turnId of placed?.ended ?? []) {
    // oxlint-disable-next-line no-await-in-loop -- One placement ends few Turns.
    await publishTurnEnded({ queue }, { conversationId, turnId });
  }
  if (placed?.wakeAtMs !== undefined) {
    // Each placement decides held inputs again, so a later wake for the same
    // time sends nothing new.
    await publishWake({ queue }, conversationId, {
      delayMs: Math.max(0, placed.wakeAtMs - Date.now()),
      idempotencyKey: `hold:${conversationId}:${placed.wakeAtMs}`,
    });
  }
}

// Writes a plan under the Conversation lock. Returns the queued Turns that a
// supersede ended.
async function applyPlacement(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  plan: PlacementPlan,
): Promise<string[]> {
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
  await update(plan.drop, { droppedAt: sql`now()` });
  await update(plan.hold, {
    heldAt: sql`coalesce(${juniorTurnInbox.heldAt}, now())`,
  });
  await update(plan.unhold, { heldAt: null });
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
  if (plan.carry) {
    // The database keeps one group key per Turn, so a carried input takes
    // the Turn's. Its hold time marks it as context of the Turn.
    await update(plan.carry.inputIds, {
      turnId: turnOf(plan.carry.turn),
      groupKey: plan.carry.groupKey,
      heldAt: sql`coalesce(${juniorTurnInbox.heldAt}, now())`,
    });
  }
  return ended;
}

// Takes inputs of an ended Turn off it, so they wait again and the next
// placement places them. Call it under the Conversation lock.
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
    .set({ droppedAt: sql`now()` })
    .where(
      inArray(
        juniorTurnInbox.id,
        inputs.map((input) => input.inputId),
      ),
    );
}

/**
 * Ends a running Turn as failed and, in the same commit, returns its inputs
 * that arrived after its last claim to wait; it drops the rest. A crash
 * after the commit loses no input: the sweep finds the waiting input.
 * `discarded` is the usage of a failed model reply that the Turn drops.
 * False when the lease is lost, and then nothing changes.
 */
export async function endFailedTurn(
  { executor }: Pick<EngineContext, "executor">,
  lease: TurnLease & { conversationId: string },
  endReason: string,
  failure: TurnFailure,
  discarded?: AgentTurnUsage,
): Promise<boolean> {
  return executor.transaction(() =>
    withConversationEventLock(executor, lease.conversationId, async () => {
      if (
        !(await failTurn({ executor }, lease, endReason, failure, discarded))
      ) {
        return false;
      }
      const leftovers = (
        await findUnreadInputs({ executor }, lease.turnId)
      ).filter((input) => input.attemptedAt === null);
      await returnInputs({ executor }, leftovers);
      return true;
    }),
  );
}

/** The Turns that a stop cancelled, and where their unread inputs went. */
export type StoppedTurns = {
  /** The cancelled Turns, in run order. */
  turnIds: string[];
  /**
   * Unread inputs that the stop dropped. A stopped Turn's stay on it, and
   * waiting ones are marked dropped.
   */
  dropped: SourcedUnreadInput[];
  /** Unread inputs that wait for the next placement. */
  returned: SourcedUnreadInput[];
};

/**
 * Stops a Conversation's work by sent time. In one commit under the lock it
 * cancels every open Turn. Their unread inputs and the unheld waiting ones
 * sent after `sentAtOrBeforeMs` that `canMove` accepts wait to be placed;
 * the rest drop. Then it reconciles each stopped Turn, which wakes.
 */
export async function stopTurns(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  conversationId: string,
  {
    sentAtOrBeforeMs,
    canMove = () => true,
  }: {
    sentAtOrBeforeMs?: number | undefined;
    canMove?: ((input: SourcedUnreadInput) => boolean) | undefined;
  } = {},
): Promise<StoppedTurns> {
  const afterCutoff = (input: SourcedUnreadInput) =>
    sentAtOrBeforeMs !== undefined &&
    input.sentAt.getTime() > sentAtOrBeforeMs &&
    canMove(input);
  const stopped = await executor.transaction(() =>
    withConversationEventLock(executor, conversationId, async () => {
      const waiting = await findSourcedWaitingInputs(
        { executor },
        conversationId,
      );
      const turnIds = await cancelTurns({ executor }, conversationId);
      const unread: SourcedUnreadInput[] = [];
      for (const turnId of turnIds) {
        // oxlint-disable-next-line no-await-in-loop -- Few Turns stop at once.
        unread.push(...(await findSourcedUnreadInputs({ executor }, turnId)));
      }
      await returnInputs({ executor }, unread.filter(afterCutoff));
      await dropInputs(
        { executor },
        waiting.filter((input) => !afterCutoff(input)),
      );
      const all = [...unread, ...waiting];
      return {
        turnIds,
        dropped: all.filter((input) => !afterCutoff(input)),
        returned: all.filter(afterCutoff),
      };
    }),
  );
  for (const turnId of stopped.turnIds) {
    // The stop is committed, so a failed send does not fail it, and the
    // caller still gets the input it dropped. The sweep (`sweep.ts`) finds
    // a returned input whose wake was lost.
    try {
      // oxlint-disable-next-line no-await-in-loop -- Few Turns stop at once.
      await reconcileTurn({ executor, queue }, turnId);
    } catch (error) {
      logException(error, "turn.stop.reconcile.failed", {
        "app.turn.id": turnId,
        "gen_ai.conversation.id": conversationId,
      });
    }
  }
  // With no stopped Turn to reconcile, nothing else wakes the inputs that
  // stay waiting.
  if (stopped.turnIds.length === 0 && stopped.returned.length > 0) {
    try {
      await publishWake({ queue }, conversationId);
    } catch (error) {
      logException(error, "turn.stop.wake.failed", {
        "gen_ai.conversation.id": conversationId,
      });
    }
  }
  return stopped;
}

/**
 * Sends the Turn-ended message again for each Turn of the Conversation that
 * ended at or after `since`. The consumer of that message handles a Turn
 * once, however often the message comes.
 */
export async function resendTurnsEnded(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  conversationId: string,
  since: Date,
): Promise<void> {
  for (const turnId of await findTurnsEndedSince(
    { executor },
    conversationId,
    since,
  )) {
    // oxlint-disable-next-line no-await-in-loop -- One wake ends few Turns.
    await publishTurnEnded({ queue }, { conversationId, turnId });
  }
}

/**
 * Brings the queue in line with this Turn's stored state, so it is safe to
 * repeat: it says the Turn ended if it has, then wakes the Conversation
 * unless a Turn runs. `wake: false` leaves the wake out, for the wake's own
 * loop. Call it after its commit, outside a transaction.
 */
export async function reconcileTurn(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  turnId: string,
  { wake = true }: { wake?: boolean } = {},
): Promise<void> {
  const turn = await findTurn({ executor }, turnId);
  if (!turn) {
    return;
  }
  if (turn.state !== "queued" && turn.state !== "running") {
    await publishTurnEnded(
      { queue },
      { conversationId: turn.conversationId, turnId },
    );
  }
  if (!wake) {
    return;
  }
  const openTurn = await findOpenTurn({ executor }, turn.conversationId);
  // A running Turn's worker places the waiting inputs at its next pass.
  if (openTurn?.state !== "running") {
    await publishWake({ queue }, turn.conversationId);
  }
}
