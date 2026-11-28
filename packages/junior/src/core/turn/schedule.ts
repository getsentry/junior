// Schedules each input that arrives into a Turn. It writes the input once,
// already with its Turn, under the Conversation lock, and wakes the
// Conversation only after that transaction commits. A wake published before
// the commit can reach a worker that does not see the Turn yet: it finds
// nothing to claim, the wake is acknowledged, and the Turn never runs.
// `assignTurn` picks which Turn takes the input.
//
// After any change to a Turn, `reconcileTurn` brings the queue in line with
// the Turn's stored state. It lives here because a failed Turn hands on its
// late inputs through `assignTurn`, and only this file writes input rows.
// Every part of it is safe to repeat: every path in `advanceConversation`
// runs it, and a redelivered wake runs `resendTurnsEnded`.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { logException } from "@/chat/logging";
import type { AgentTurnUsage } from "@/chat/usage";
import { withConversationEventLock } from "@/conversation-events/lock";
import { publishTurnEnded } from "@/core/turn/ended";
import type { EngineContext } from "@/core/engine-context";
import {
  findInputTurn,
  findSourcedUnreadInputs,
  findUnreadInputs,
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
  type OpenTurn,
  supersedeTurn,
  type Turn,
  type TurnFailure,
  type TurnLease,
  TURN_PRIORITY,
} from "@/core/turn/state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurnInbox } from "@/db/schema";

/** The Turn an input went to, and whether it created the Turn or was known. */
type ScheduleResult = { turnId: string; created: boolean; duplicate: boolean };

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

/**
 * How an input that arrives during a Turn is handled: `interrupt` joins the
 * running Turn at its next step, `defer` waits for a Turn of its own.
 */
export type MailboxDelivery = "interrupt" | "defer";

/**
 * The rule for which Turn takes an input that is not a duplicate. Core owns
 * it, so every Source schedules the same way, and the host decides who may
 * share a Turn through the group key. An input joins a Turn only when its
 * group key matches. An interrupt joins the Turn that has started, and an
 * interrupt with another group key supersedes that Turn. Any input
 * joins the last Turn in line while no step of it has started. Otherwise the
 * input waits in a new Turn at the end of the line, so A1 B1 A2 makes A2 wait
 * for B1. It runs under the Conversation lock, so `openTurns` cannot change
 * before the write.
 */
function assignTurn(
  input: Pick<TurnInput, "groupKey"> & { delivery: MailboxDelivery },
  openTurns: OpenTurn[],
): { join: Turn } | { create: { priority: number }; supersede?: Turn } {
  const sameGroup = (turn: OpenTurn) => turn.groupKey === input.groupKey;
  const started = openTurns.find((turn) => turn.started);
  if (input.delivery === "interrupt" && started) {
    return sameGroup(started)
      ? { join: started }
      : { create: { priority: TURN_PRIORITY.supersede }, supersede: started };
  }
  const last = openTurns.at(-1);
  if (last && !last.started && sameGroup(last)) {
    return { join: last };
  }
  return { create: { priority: TURN_PRIORITY.normal } };
}

async function placeInput(
  { executor }: Pick<EngineContext, "executor">,
  input: TurnInput & { delivery: MailboxDelivery },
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
 * error leaves the input stored. `startDelayMs` delays the wake.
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
  { startDelayMs, ...input }: ScheduledInput,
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
      startDelayMs ? { delayMs: startDelayMs } : {},
    );
  }
  return {
    turnId: placement.turnId,
    created: placement.created,
    duplicate: placement.duplicate,
  };
}

// Not exported, like addInput: only `moveToNextTurn` moves inputs, under the
// Conversation lock. A row keeps its id and idempotency key.
async function moveInputs(
  { executor }: Pick<EngineContext, "executor">,
  inputIds: string[],
  turnId: string,
): Promise<void> {
  await executor
    .db()
    .update(juniorTurnInbox)
    .set({ turnId })
    .where(inArray(juniorTurnInbox.id, inputIds));
}

/**
 * Moves inputs of one Turn that ended to the Turn that `assignTurn` picks for
 * a deferred input. They share the ended Turn's group key, so they move
 * together. Call it under the Conversation lock.
 */
async function moveToNextTurn(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  inputs: Array<Pick<UnreadInput, "inputId" | "groupKey">>,
): Promise<void> {
  const [first] = inputs;
  if (!first) {
    return;
  }
  const choice = assignTurn(
    { ...first, delivery: "defer" },
    await findOpenTurns({ executor }, conversationId),
  );
  const target =
    "join" in choice
      ? choice.join
      : await createTurn(
          { executor },
          { conversationId, priority: choice.create.priority },
        );
  await moveInputs(
    { executor },
    inputs.map((input) => input.inputId),
    target.turnId,
  );
}

/**
 * Ends a running Turn as failed and, in the same commit, moves its inputs
 * that arrived after its last claim to the next Turn; it drops the rest. A
 * crash after the commit loses no input: the sweep finds the queued Turn.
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
      await moveToNextTurn({ executor }, lease.conversationId, leftovers);
      return true;
    }),
  );
}

/** The Turns that a stop cancelled, and where their unread inputs went. */
export type StoppedTurns = {
  /** The cancelled Turns, in run order. */
  turnIds: string[];
  /** Unread inputs that did not move. They stay on their Turn. */
  dropped: SourcedUnreadInput[];
  /** Unread inputs that moved to a queued Turn. */
  moved: SourcedUnreadInput[];
};

/**
 * Stops a Conversation's work by sent time. In one commit under the lock it
 * cancels every queued and running Turn. Their unread inputs sent after
 * `sentAtOrBeforeMs` that `canMove` accepts move to a queued Turn; the rest,
 * or all of them with no cutoff, stay and drop. Then it reconciles each
 * stopped Turn.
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
      const turnIds = await cancelTurns({ executor }, conversationId);
      const dropped: SourcedUnreadInput[] = [];
      const moved: SourcedUnreadInput[] = [];
      for (const turnId of turnIds) {
        // oxlint-disable-next-line no-await-in-loop -- Few Turns stop at once, and each move must see the Turns that the last one made.
        const unread = await findSourcedUnreadInputs({ executor }, turnId);
        const later = unread.filter(afterCutoff);
        dropped.push(...unread.filter((input) => !afterCutoff(input)));
        moved.push(...later);
        // oxlint-disable-next-line no-await-in-loop -- As above.
        await moveToNextTurn({ executor }, conversationId, later);
      }
      return { turnIds, dropped, moved };
    }),
  );
  for (const turnId of stopped.turnIds) {
    // The stop is committed, so a failed send does not fail it, and the
    // caller still gets the input it dropped. The sweep (`sweep.ts`) sends
    // the wake of the queued Turn again.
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
 * repeat: it says the Turn ended if it has, then wakes the Conversation if
 * its open Turn is queued. Call it after the commit that it follows, outside
 * a transaction, so a worker that takes a message sees that commit.
 */
export async function reconcileTurn(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  turnId: string,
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
  const openTurn = await findOpenTurn({ executor }, turn.conversationId);
  // A running Turn has a worker, so it needs no wake.
  if (openTurn?.state === "queued") {
    await publishWake({ queue }, turn.conversationId);
  }
}
