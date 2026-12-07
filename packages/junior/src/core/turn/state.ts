// The state changes of a Turn: claimTurn runs a queued Turn, or takes over a
// running one whose lease expired. commitStep completes it, queues it again
// (continue), as releaseTurn does, or makes it wait (see `wait-state.ts`).
// failTurn fails it. cancelTurns ends an open Turn. completed, failed and
// cancelled are final. A lease covers one step. `not_before` holds a backoff.
import { randomUUID } from "node:crypto";
import type { UserMessage } from "@earendil-works/pi-ai";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import {
  addAgentTurnUsage,
  agentTurnCostUsd,
  type AgentTurnUsage,
} from "@/chat/usage";
import { withConversationEventLock } from "@/conversation-events/lock";
import { readEventCursor } from "@/conversation-events/store";
import type { HistoryReplacement } from "@/core/history/items";
import { appendTurnHistory, replaceAgentHistory } from "@/core/history/write";
import type { EngineContext } from "@/core/engine-context";
import { promptHostEvents, type PromptMessage } from "@/core/prompt/assemble";
import { clearTurnScopedPayloads, findUnreadInputs } from "@/core/turn/inbox";
import { recordReplies } from "@/core/turn/outbox";
import { endWorkPending, runOrder, turnAhead } from "@/core/turn/run-order";
import {
  afterReplyHistoryEntries,
  promptHistoryEntries,
  promptInputReadEvents,
  stepHistoryEntries,
} from "@/core/turn/history-entries";
import type { StepResult } from "@/core/turn/step";
import { stepFactEvents, type StepFact } from "@/core/turn/step-facts";
import { selectDiscardedUsage } from "@/core/turn/discarded-usage";
import { cancelOlderWaits, waitCleared } from "@/core/turn/wait-state";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnSource } from "@/db/schema/turn-inbox";
import type {
  TurnFailureCode,
  TurnState,
  TurnWaitKind,
} from "@/db/schema/turns";
import { usdToMicroUsd } from "@/db/micro-usd";
import type { UsageTokens } from "@/usage-schema";

/** A Turn's id and state. */
export type Turn = { turnId: string; state: TurnState };

/**
 * Turn priorities: a lower number runs first. A Turn that supersedes the
 * running Turn runs before every other queued Turn. A Turn that waited queues
 * behind the Turns that came while it waited, and a claim gives it the normal
 * priority again, so no Turn that queues after the claim supersedes it.
 */
export const TURN_PRIORITY = { supersede: 0, normal: 1, resumed: 2 } as const;

/** How a Turn ends. Core stores `endReason` and does not read it. */
export type TurnEnd = {
  state: "completed" | "failed" | "cancelled";
  endReason?: string;
};

/** The end of a Turn that a newer Turn replaced. */
export const SUPERSEDED_END = {
  state: "cancelled",
  endReason: "superseded",
} as const satisfies TurnEnd;

/** The other columns that the commit which ends a Turn sets. */
type TurnEndColumns = Omit<
  PgUpdateSetSource<typeof juniorTurns>,
  "state" | "endReason" | "endedAt" | "endPublishedAt"
>;

/**
 * Ends the Turns that `where` matches as `end`, with the other columns of the
 * same commit, and returns their ids. It is the only writer of `ended_at`.
 * `handedBack` names the inputs that the caller returns to wait, which keep
 * their Turn-scoped payload. One statement ends the Turns and clears the rest.
 */
export async function endTurns(
  { executor }: Pick<EngineContext, "executor">,
  where: SQL | undefined,
  end: TurnEnd,
  set: TurnEndColumns,
  handedBack: readonly string[],
): Promise<string[]> {
  const db = executor.db();
  const ended = db.$with("ended_turns").as(
    db
      .update(juniorTurns)
      .set({
        ...set,
        state: end.state,
        ...(end.endReason === undefined
          ? undefined
          : { endReason: end.endReason }),
        updatedAt: sql`now()`,
        endedAt: sql`now()`,
      })
      .where(where)
      .returning({ id: juniorTurns.id }),
  );
  const cleared = clearTurnScopedPayloads(
    db,
    db.select({ id: ended.id }).from(ended),
    handedBack,
  );
  const rows = await db
    .with(ended, cleared)
    .select({ id: ended.id })
    .from(ended);
  return rows.map((row) => row.id);
}

/**
 * Records that the Turn-ended message of each of `turnIds` was sent, and
 * returns the ids that this call recorded. It is the only writer of
 * `end_published_at`. A `resent` message moves the send time of a Turn
 * whose end work is not done, so the sweep waits again before it resends.
 */
export async function markEndsPublished(
  { executor }: Pick<EngineContext, "executor">,
  turnIds: readonly string[],
  { resent = false }: { resent?: boolean } = {},
): Promise<string[]> {
  if (turnIds.length === 0) {
    return [];
  }
  const rows = await executor
    .db()
    .update(juniorTurns)
    .set({ endPublishedAt: sql`now()` })
    .where(
      and(
        inArray(juniorTurns.id, [...turnIds]),
        resent
          ? isNull(juniorTurns.endHandledAt)
          : isNull(juniorTurns.endPublishedAt),
      ),
    )
    .returning({ id: juniorTurns.id });
  return rows.map((row) => row.id);
}

/**
 * Counts one try of an ended Turn's Turn-ended work and returns the count.
 * Undefined when the work finished or the Turn has not ended.
 */
export async function countEndWorkAttempt(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<number | undefined> {
  const [row] = await executor
    .db()
    .update(juniorTurns)
    .set({ endHandleAttempts: sql`${juniorTurns.endHandleAttempts} + 1` })
    .where(
      and(
        eq(juniorTurns.id, turnId),
        isNotNull(juniorTurns.endedAt),
        isNull(juniorTurns.endHandledAt),
      ),
    )
    .returning({ attempts: juniorTurns.endHandleAttempts });
  return row?.attempts;
}

/** Records the Turn's Turn-ended work finished, so the next Turn can start. */
export async function markEndWorkDone(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<void> {
  await executor
    .db()
    .update(juniorTurns)
    .set({ endHandledAt: sql`now()` })
    .where(and(eq(juniorTurns.id, turnId), isNull(juniorTurns.endHandledAt)));
}

/**
 * The lease of one invocation on one step of a Turn. A fenced write matches
 * only while the Turn runs under this `lease_epoch`, so a worker that lost its
 * lease changes nothing. A commit also matches only at the claimed
 * `step_seq`, so a second commit of the same step changes nothing.
 */
export type TurnLease = { turnId: string; leaseEpoch: number };

/** A Turn that one invocation claimed to run its next step. */
export type ClaimedTurn = TurnLease & {
  conversationId: string;
  stepSeq: number;
  /** Claims of this step so far, including this one. */
  attempts: number;
  /** Wait reasons whose clear queued the Turn again since its last commit. */
  resumedFrom: string[];
  /**
   * Since its last commit, a clear or an input that joined the waiting Turn
   * queued it again.
   */
  resumed: boolean;
  /**
   * The claim took the Turn from a lease that expired, so the try before it
   * lost its worker and did not release the Turn.
   */
  tookOverExpiredLease: boolean;
};

/**
 * The columns that end a step's lease. They add the time since the step's
 * claim to the Turn's active time, so waits and queue time do not count. A
 * Turn with no running step adds nothing.
 */
export const LEASE_ENDED = {
  leaseOwner: null,
  leaseExpiresAt: null,
  stepStartedAt: null,
  activeMs: sql`${juniorTurns.activeMs} + coalesce((extract(epoch from now() - ${juniorTurns.stepStartedAt}) * 1000)::bigint, 0)`,
};

// Writers take the Conversation lock before the Turn row, in that order, so
// they cannot deadlock, and a claim cannot start a Turn while `placeInputs`
// decides where an input goes. Lease times use the database clock, so hosts
// agree on expiry.
function leaseExpiry(leaseMs: number) {
  return sql`now() + ${leaseMs}::integer * interval '1 millisecond'`;
}

// A time `ms` after now, on the database clock.
function afterMs(ms: number) {
  return sql`now() + ${Math.ceil(ms)}::bigint * interval '1 millisecond'`;
}

/** The Turn is not waiting out a retry backoff. */
export function pastNotBefore() {
  return or(
    isNull(juniorTurns.notBefore),
    lte(juniorTurns.notBefore, sql`now()`),
  );
}

function leaseFence(lease: TurnLease) {
  return and(
    eq(juniorTurns.id, lease.turnId),
    eq(juniorTurns.state, "running"),
    eq(juniorTurns.leaseEpoch, lease.leaseEpoch),
  );
}

/**
 * Inserts a queued Turn. It sends no wake: the caller publishes the Turn
 * after its transaction commits, so a worker can claim it.
 */
export async function createTurn(
  { executor }: Pick<EngineContext, "executor">,
  args: { conversationId: string; priority: number },
): Promise<Turn> {
  const turnId = randomUUID();
  await executor
    .db()
    .insert(juniorTurns)
    .values({ ...args, id: turnId, state: "queued" });
  return { turnId, state: "queued" };
}

/**
 * Why a Turn failed: where it stopped, a short fixed label for why, such as
 * the kind of a failed model request, and the host's reference to the
 * failure.
 */
export type TurnFailure = {
  failureCode: TurnFailureCode;
  failureReason?: string;
  eventId?: string;
};

/** A Turn with the facts that `reconcileTurn` needs, and its failure. */
export type TurnRecord = Turn & {
  conversationId: string;
  failureCode: TurnFailureCode | null;
  failureReason: string | null;
  failureEventId: string | null;
  /** For a `model_failed` Turn, the shortened provider message. */
  endReason: string | null;
  /** When the Turn started running. Null if it never ran. */
  startedAt: Date | null;
  /** When the Turn ended. Null while it's queued or running. */
  endedAt: Date | null;
  /** The time that its steps ran, without waits and queue time. */
  activeMs: number;
};

/** Finds a Turn by id. Undefined when it does not exist. */
export async function findTurn(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<TurnRecord | undefined> {
  const [turn] = await executor
    .db()
    .select({
      turnId: juniorTurns.id,
      state: juniorTurns.state,
      conversationId: juniorTurns.conversationId,
      failureCode: juniorTurns.failureCode,
      failureReason: juniorTurns.failureReason,
      failureEventId: juniorTurns.failureEventId,
      endReason: juniorTurns.endReason,
      startedAt: juniorTurns.startedAt,
      endedAt: juniorTurns.endedAt,
      activeMs: juniorTurns.activeMs,
    })
    .from(juniorTurns)
    .where(eq(juniorTurns.id, turnId));
  return turn;
}

// The columns that add `usage` to the Turn's discarded usage, for the fenced
// update that releases or ends the Turn. Only the lease holder writes them,
// so it can read and add here instead of in SQL.
async function discardedUsageUpdate(
  { executor }: Pick<EngineContext, "executor">,
  lease: TurnLease,
  usage: AgentTurnUsage | undefined,
): Promise<{ discardedCostMicroUsd?: number; discardedTokens?: UsageTokens }> {
  const current = usage
    ? await selectDiscardedUsage({ executor }, leaseFence(lease))
    : undefined;
  if (!current) {
    return {};
  }
  const { cost: _, ...tokens } = addAgentTurnUsage(current.tokens, usage) ?? {};
  return {
    discardedCostMicroUsd:
      current.costMicroUsd + usdToMicroUsd(agentTurnCostUsd(usage) ?? 0),
    discardedTokens: tokens,
  };
}

/**
 * Finds the Turn of a Conversation that has not ended: the running Turn, else
 * the next queued Turn by priority and age.
 */
export async function findOpenTurn(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<Turn | undefined> {
  const [turn] = await executor
    .db()
    .select({ turnId: juniorTurns.id, state: juniorTurns.state })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        inArray(juniorTurns.state, ["queued", "running"]),
      ),
    )
    .orderBy(...runOrder)
    .limit(1);
  return turn;
}

/** A Turn that has not ended, with the group key of its inputs. */
export type OpenTurn = Turn & {
  groupKey: string;
  /** The Source of its first input. Core passes it to the host's rules. */
  source: TurnSource;
  /** True once any step of the Turn has been claimed. */
  started: boolean;
  /** Where a waiting Turn's step stopped, else null. */
  waitKind: TurnWaitKind | null;
  /** True when its inputs are interrupts or steers, not deferred input. */
  interrupt: boolean;
};

/**
 * Finds the Turns of a Conversation that can still take inputs, in run order:
 * those that have not ended, less a running Turn that another Turn
 * supersedes. A waiting Turn is in it, so an input of its group can join it.
 */
export async function findOpenTurns(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<OpenTurn[]> {
  // Grouping by group key gives one row per Turn, because a database
  // constraint keeps the inputs of a Turn on one group key.
  const rows = await executor
    .db()
    .select({
      turnId: juniorTurns.id,
      state: juniorTurns.state,
      groupKey: juniorTurnInbox.groupKey,
      source: sql<TurnSource>`(array_agg(${juniorTurnInbox.source} order by ${juniorTurnInbox.createdAt}))[1]`,
      waitKind: juniorTurns.waitKind,
      interrupt: sql<boolean>`bool_or(${juniorTurnInbox.delivery} <> 'defer')`,
      stepSeq: juniorTurns.stepSeq,
      attempts: juniorTurns.attempts,
    })
    .from(juniorTurns)
    .innerJoin(juniorTurnInbox, eq(juniorTurnInbox.turnId, juniorTurns.id))
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        or(
          inArray(juniorTurns.state, ["queued", "waiting"]),
          and(
            eq(juniorTurns.state, "running"),
            notExists(turnAhead({ executor })),
          ),
        ),
      ),
    )
    .groupBy(juniorTurns.id, juniorTurnInbox.groupKey)
    .orderBy(...runOrder);
  return rows.map(({ stepSeq, attempts, ...turn }) => ({
    ...turn,
    started: stepSeq > 0 || attempts > 0,
  }));
}

// A Turn that `supersedeTurn` moved behind another Turn. It ends at its next
// commit or release instead of queuing again.
async function isSuperseded(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<boolean> {
  const rows = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(and(eq(juniorTurns.id, turnId), exists(turnAhead({ executor }))));
  return rows.length > 0;
}

/**
 * Makes way for a Turn that supersedes this one. Call it under the
 * Conversation lock. A queued Turn has no step in flight, so it ends now and
 * moves `lease_epoch`. A running Turn moves behind the new Turn, and
 * `commitStep` or `releaseTurn` ends it, so the step's work is kept, unless
 * its last tool calls ask to wait. True when the Turn ended now.
 */
export async function supersedeTurn(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<boolean> {
  const ended = await endTurns(
    { executor },
    and(eq(juniorTurns.id, turnId), eq(juniorTurns.state, "queued")),
    SUPERSEDED_END,
    { leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1` },
    [],
  );
  await executor
    .db()
    .update(juniorTurns)
    .set({ priority: TURN_PRIORITY.normal, updatedAt: sql`now()` })
    .where(and(eq(juniorTurns.id, turnId), eq(juniorTurns.state, "running")));
  return ended.length > 0;
}

/**
 * Claims a Turn to run its next step: the Conversation's next queued Turn
 * past its `not_before`, or a running Turn whose lease expired, so a wake
 * after a crash resumes it. Any other Turn gets undefined, so a Conversation
 * runs one Turn at a time, in order. Each claim moves `lease_epoch` and
 * `attempts` under the Conversation lock. Its lease ends `leaseMs` later.
 */
export async function claimTurn(
  {
    executor,
    owner,
    leaseMs,
  }: Pick<EngineContext, "executor" | "owner" | "leaseMs">,
  turnId: string,
): Promise<ClaimedTurn | undefined> {
  const turn = await findTurn({ executor }, turnId);
  if (!turn) {
    return undefined;
  }
  const claim = () =>
    executor
      .db()
      .update(juniorTurns)
      .set({
        state: "running",
        leaseOwner: owner,
        leaseExpiresAt: leaseExpiry(leaseMs),
        leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
        attempts: sql`${juniorTurns.attempts} + 1`,
        priority: sql`least(${juniorTurns.priority}, ${TURN_PRIORITY.normal})`,
        notBefore: null,
        startedAt: sql`coalesce(${juniorTurns.startedAt}, now())`,
        stepStartedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(juniorTurns.id, turnId),
          or(
            and(
              eq(juniorTurns.state, "queued"),
              pastNotBefore(),
              notExists(turnAhead({ executor })),
              // So what the end work writes comes before this Turn.
              notExists(endWorkPending({ executor })),
            ),
            and(
              eq(juniorTurns.state, "running"),
              lte(juniorTurns.leaseExpiresAt, sql`now()`),
            ),
          ),
        ),
      )
      .returning({
        turnId: juniorTurns.id,
        leaseEpoch: juniorTurns.leaseEpoch,
        conversationId: juniorTurns.conversationId,
        stepSeq: juniorTurns.stepSeq,
        attempts: juniorTurns.attempts,
        resumedFrom: sql<
          string[]
        >`coalesce(${juniorTurns.resumedWaitReasons}, '[]'::jsonb)`,
        resumed: sql<boolean>`${juniorTurns.resumedWaitReasons} is not null`,
      });
  // Under the lock, the state before the claim is the one the claim sees.
  // Only an expired lease lets a claim take a running Turn.
  const claimed = await executor.transaction(() =>
    withConversationEventLock(executor, turn.conversationId, async () => {
      const [before] = await executor
        .db()
        .select({ state: juniorTurns.state })
        .from(juniorTurns)
        .where(eq(juniorTurns.id, turnId));
      const [row] = await claim();
      return (
        row && { ...row, tookOverExpiredLease: before?.state === "running" }
      );
    }),
  );
  return claimed;
}

/**
 * Checks without a write that the lease still holds: the Turn runs under the
 * caller's `lease_epoch`. False after a cancel or a takeover.
 */
export async function holdsLease(
  { executor }: Pick<EngineContext, "executor">,
  lease: TurnLease,
): Promise<boolean> {
  const rows = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(leaseFence(lease));
  return rows.length > 0;
}

/** A step that adds messages to the history and goes on or ends. */
type CommittableStep = Exclude<
  StepResult,
  { outcome: "failed" | "failed_after_batch" | "compacted" }
>;

/**
 * Commits a step in one transaction: the prompt's new messages and read
 * inputs, the step's messages, `afterReply` and facts, an outbox row per new
 * reply and the `discarded` usage. A continuing Turn queues again. `batch`:
 * a superseded Turn keeps its lease for the tool calls of its reply.
 * Undefined, with no write, on a lost lease.
 */
export async function commitStep(
  {
    executor,
    recordTurnEnd,
  }: Pick<EngineContext, "executor" | "recordTurnEnd">,
  turn: TurnLease & { conversationId: string; stepSeq: number },
  step: CommittableStep,
  prompt: PromptMessage[],
  afterReply: UserMessage[],
  {
    discarded,
    facts,
  }: { discarded: AgentTurnUsage | undefined; facts: readonly StepFact[] } = {
    discarded: undefined,
    facts: [],
  },
): Promise<
  | "continue"
  | "completed"
  | "superseded"
  | "batch"
  | { cancelled: string[] }
  | undefined
> {
  const nextStep = {
    stepSeq: sql`${juniorTurns.stepSeq} + 1`,
    attempts: 0,
    ...LEASE_ENDED,
    // A clear holds until a tool batch asks to wait, as any step before it
    // can run while the clear lands.
    ...("wait" in step ? { clearedWaitReasons: null } : undefined),
    resumedWaitReasons: null,
    updatedAt: sql`now()`,
  };
  return executor.transaction(() =>
    withConversationEventLock(executor, turn.conversationId, async () => {
      const next = {
        ...nextStep,
        ...(await discardedUsageUpdate({ executor }, turn, discarded)),
      };
      const outcome = await commitOutcome(
        { executor },
        turn.turnId,
        step,
        prompt,
      );
      const cleared =
        outcome === "waiting" && "wait" in step
          ? await waitCleared({ executor }, leaseFence(turn), step.wait)
          : [];
      const wait =
        outcome === "waiting" && "wait" in step && !cleared.length
          ? step.wait
          : undefined;
      const fence = and(
        leaseFence(turn),
        eq(juniorTurns.conversationId, turn.conversationId),
        eq(juniorTurns.stepSeq, turn.stepSeq),
      );
      const rows =
        !wait && (outcome === "completed" || outcome === "superseded")
          ? await endTurns(
              { executor },
              fence,
              outcome === "completed" ? { state: "completed" } : SUPERSEDED_END,
              next,
              [],
            )
          : await executor
              .db()
              .update(juniorTurns)
              .set(
                wait
                  ? {
                      ...next,
                      state: "waiting",
                      waitReasons: wait.reasons,
                      // On the database clock, which `waitExpired` compares
                      // it to. A wait with no end never passes it.
                      waitUntil:
                        wait.untilMs === undefined
                          ? sql`'infinity'::timestamptz`
                          : afterMs(wait.untilMs - Date.now()),
                      waitKind:
                        step.outcome === "waiting_before_request"
                          ? "before_request"
                          : "tool_call",
                    }
                  : {
                      ...next,
                      // The invocation keeps the lease to run the batch,
                      // and the batch's step starts its active time now.
                      ...(outcome === "batch"
                        ? {
                            leaseOwner: sql`${juniorTurns.leaseOwner}`,
                            leaseExpiresAt: sql`${juniorTurns.leaseExpiresAt}`,
                            stepStartedAt: sql`now()`,
                          }
                        : { state: "queued" as const }),
                      resumedWaitReasons: cleared.length ? cleared : null,
                    },
              )
              .where(fence)
              .returning({ id: juniorTurns.id });
      if (rows.length === 0) {
        return undefined;
      }
      await appendTurnHistory(
        executor,
        turn.conversationId,
        turn.turnId,
        [
          ...promptHistoryEntries(turn, prompt),
          ...stepHistoryEntries(turn, "messages" in step ? step.messages : []),
          ...afterReplyHistoryEntries(turn, afterReply),
        ],
        [
          ...promptHostEvents(prompt),
          ...promptInputReadEvents(prompt),
          ...stepFactEvents(turn, facts),
        ],
      );
      await recordReplies({ executor }, turn);
      if (!wait && outcome === "completed") {
        await recordTurnEnd({ executor }, turn);
      }
      if (wait) {
        return { cancelled: await cancelOlderWaits({ executor }, turn, wait) };
      }
      // A wait that cleared before its commit queues the Turn instead.
      return outcome === "waiting" ? "continue" : outcome;
    }),
  );
}

/**
 * A completed step ends the Turn, and a waiting step makes it wait, only when
 * the commit reads every unread input. The scheduler can add an input after
 * the step read them, and the Conversation lock keeps more out until the
 * commit ends. A step that missed one continues, so the next step answers it.
 */
async function commitOutcome(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
  step: CommittableStep,
  prompt: PromptMessage[],
): Promise<"continue" | "completed" | "waiting" | "superseded" | "batch"> {
  if (step.outcome !== "continue") {
    const read = new Set(
      prompt.flatMap((entry) =>
        entry.source === "input" ? entry.inputIds : [],
      ),
    );
    // A wait before the model request read no input, so its inputs stay
    // unread for the step after the wait.
    const readAll =
      step.outcome === "waiting_before_request" ||
      (await findUnreadInputs({ executor }, turnId)).every((input) =>
        read.has(input.inputId),
      );
    if (
      readAll &&
      // A newer input replaced a superseded Turn, so it ends instead of a
      // wait before its request. A wait that its last tool calls ask for
      // still holds, and the newer Turn runs first.
      (step.outcome !== "waiting_before_request" ||
        !(await isSuperseded({ executor }, turnId)))
    ) {
      return step.outcome === "completed" ? "completed" : "waiting";
    }
  }
  // A superseded Turn's unread inputs stay on it and are dropped, so its
  // final reply is the last answer that it gives. The tool calls of its last
  // reply still run first, so the next Turn reads their results.
  if (await isSuperseded({ executor }, turnId)) {
    return opensToolBatch(step) ? "batch" : "superseded";
  }
  // A final reply that missed an input commits with its outbox row, and the
  // next step answers the input, as main posts the reply and then steers the
  // input into its Turn (src/chat/agent/index.ts:1011-1028, :1164).
  return "continue";
}

function opensToolBatch(step: CommittableStep): boolean {
  return (
    "messages" in step &&
    step.messages.some(
      (message) =>
        message.role === "assistant" &&
        message.content.some((part) => part.type === "toolCall"),
    )
  );
}

function compactionEventKey(turnId: string, stepSeq: number): string {
  return `compaction:${turnId}:${stepSeq}`;
}

/**
 * Commits a compacted step in one transaction: stores `replacement` when the
 * History version is still `historyVersion`, and queues the Turn's next step.
 * When another replacement came first, it queues the same step again with no
 * write, as a used attempt. A superseded Turn ends instead, as at a commit.
 * Undefined, with no write, when the lease is lost.
 */
export async function commitCompaction(
  { executor }: Pick<EngineContext, "executor">,
  turn: TurnLease & { conversationId: string; stepSeq: number },
  replacement: HistoryReplacement,
  historyVersion: number,
): Promise<"continue" | "requeued" | "superseded" | undefined> {
  return executor.transaction(() =>
    withConversationEventLock(executor, turn.conversationId, async () => {
      const cursor = await readEventCursor(executor, turn.conversationId);
      const current = cursor.historyVersion === historyVersion;
      const superseded = await isSuperseded({ executor }, turn.turnId);
      const released = {
        // A conflict runs the same step again and keeps its attempts, so a
        // host whose replacements keep conflicting runs out of attempts.
        stepSeq: sql`${juniorTurns.stepSeq} + ${current ? 1 : 0}`,
        attempts: current ? 0 : sql`${juniorTurns.attempts}`,
        ...LEASE_ENDED,
        updatedAt: sql`now()`,
      };
      const fence = and(
        leaseFence(turn),
        eq(juniorTurns.conversationId, turn.conversationId),
        eq(juniorTurns.stepSeq, turn.stepSeq),
      );
      const rows = superseded
        ? await endTurns({ executor }, fence, SUPERSEDED_END, released, [])
        : await executor
            .db()
            .update(juniorTurns)
            .set({ ...released, state: "queued" })
            .where(fence)
            .returning({ id: juniorTurns.id });
      if (rows.length === 0) {
        return undefined;
      }
      if (current) {
        // A superseded Turn keeps the step's work, as `commitStep` does.
        await replaceAgentHistory(executor, turn.conversationId, cursor, {
          replacement,
          turnId: turn.turnId,
          idempotencyKey: compactionEventKey(turn.turnId, turn.stepSeq),
        });
      }
      if (superseded) {
        return "superseded";
      }
      return current ? "continue" : "requeued";
    }),
  );
}

/**
 * Ends a running Turn as failed, with the reason and the failure details.
 * `discarded` is the usage of the model reply that the step drops. False when
 * the lease is lost. The engine calls it through `endFailedTurn`, which also
 * moves the Turn's late inputs, `handedBack`.
 */
export async function failTurn(
  { executor }: Pick<EngineContext, "executor">,
  lease: TurnLease,
  endReason: string,
  failure: TurnFailure,
  handedBack: readonly string[],
  discarded?: AgentTurnUsage,
): Promise<boolean> {
  const ended = await endTurns(
    { executor },
    leaseFence(lease),
    { state: "failed", endReason },
    {
      ...(await discardedUsageUpdate({ executor }, lease, discarded)),
      failureCode: failure.failureCode,
      failureReason: failure.failureReason ?? null,
      failureEventId: failure.eventId ?? null,
      ...LEASE_ENDED,
    },
    handedBack,
  );
  return ended.length > 0;
}

/**
 * Queues a running Turn again after its invocation failed, so a retry can
 * claim the step, at once or `delayMs` later. The failed attempt still
 * counts. A Turn that another Turn supersedes ends instead, like at a commit.
 * `discarded` is the usage of the failed model reply that the retry drops.
 * Returns the Turn's new state, or undefined when the lease is lost.
 */
export async function releaseTurn(
  { executor }: Pick<EngineContext, "executor">,
  lease: TurnLease & { conversationId: string },
  {
    discarded,
    delayMs,
  }: { discarded?: AgentTurnUsage | undefined; delayMs?: number } = {},
): Promise<TurnState | undefined> {
  return executor.transaction(() =>
    withConversationEventLock(executor, lease.conversationId, async () => {
      const released = {
        ...(await discardedUsageUpdate({ executor }, lease, discarded)),
        ...LEASE_ENDED,
        notBefore: delayMs ? afterMs(delayMs) : null,
        updatedAt: sql`now()`,
      };
      if (await isSuperseded({ executor }, lease.turnId)) {
        const ended = await endTurns(
          { executor },
          leaseFence(lease),
          SUPERSEDED_END,
          released,
          [],
        );
        return ended.length > 0 ? SUPERSEDED_END.state : undefined;
      }
      const rows = await executor
        .db()
        .update(juniorTurns)
        .set({ ...released, state: "queued" })
        .where(leaseFence(lease))
        .returning({ state: juniorTurns.state });
      return rows[0]?.state;
    }),
  );
}
