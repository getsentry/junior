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
} from "@/usage";
import { withThreadEventLock } from "@/thread-events/lock";
import { readEventCursor } from "@/thread-events/store";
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
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { cancelOlderWaits, waitCleared } from "@/core/turn/wait-state";
import { juniorTurns } from "@/db/schema/turns";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";
import type { TurnSource } from "@/db/schema/turn-inbox";
import type {
  TurnFailureCode,
  TurnState,
  TurnWaitKind,
} from "@/db/schema/turns";
import { usdToMicroUsd } from "@/db/micro-usd";
import type { UsageTokens } from "@/usage-schema";

export type Turn = { turnId: string; state: TurnState };

export const TURN_PRIORITY = { supersede: 0, normal: 1, resumed: 2 } as const;

export type TurnEnd = {
  state: "completed" | "failed" | "cancelled";
  endReason?: string;
};

export const SUPERSEDED_END = {
  state: "cancelled",
  endReason: "superseded",
} as const satisfies TurnEnd;

type TurnEndColumns = Omit<
  PgUpdateSetSource<typeof juniorTurns>,
  "state" | "endReason" | "endedAt" | "endPublishedAt"
>;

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

export type TurnLease = { turnId: string; leaseEpoch: number };

export type ClaimedTurn = TurnLease & {
  threadId: string;
  stepSeq: number;
  attempts: number;
  resumedFrom: string[];
  resumed: boolean;
  tookOverExpiredLease: boolean;
};

export const LEASE_ENDED = {
  leaseOwner: null,
  leaseExpiresAt: null,
  stepStartedAt: null,
  activeMs: sql`${juniorTurns.activeMs} + coalesce((extract(epoch from now() - ${juniorTurns.stepStartedAt}) * 1000)::bigint, 0)`,
};

function leaseExpiry(leaseMs: number) {
  return sql`now() + ${leaseMs}::integer * interval '1 millisecond'`;
}

function afterMs(ms: number) {
  return sql`now() + ${Math.ceil(ms)}::bigint * interval '1 millisecond'`;
}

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

export async function createTurn(
  { executor }: Pick<EngineContext, "executor">,
  args: { threadId: string; priority: number },
): Promise<Turn> {
  const turnId = randomUUID();
  await executor
    .db()
    .insert(juniorTurns)
    .values({ ...args, id: turnId, state: "queued" });
  return { turnId, state: "queued" };
}

export type TurnFailure = {
  failureCode: TurnFailureCode;
  failureReason?: string;
  eventId?: string;
};

export type TurnRecord = Turn & {
  threadId: string;
  failureCode: TurnFailureCode | null;
  failureReason: string | null;
  failureEventId: string | null;
  endReason: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  activeMs: number;
};

export async function findTurn(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<TurnRecord | undefined> {
  const [turn] = await executor
    .db()
    .select({
      turnId: juniorTurns.id,
      state: juniorTurns.state,
      threadId: juniorTurns.threadId,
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

export async function findOpenTurn(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<Turn | undefined> {
  const [turn] = await executor
    .db()
    .select({ turnId: juniorTurns.id, state: juniorTurns.state })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.threadId, threadId),
        inArray(juniorTurns.state, ["queued", "running"]),
      ),
    )
    .orderBy(...runOrder)
    .limit(1);
  return turn;
}

export type OpenTurn = Turn & {
  groupKey: string;
  source: TurnSource;
  started: boolean;
  waitKind: TurnWaitKind | null;
  interrupt: boolean;
};

export async function findOpenTurns(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<OpenTurn[]> {
  const rows = await executor
    .db()
    .select({
      turnId: juniorTurns.id,
      state: juniorTurns.state,
      groupKey: juniorTurnInbox.groupKey,
      source:
        sql<TurnSource>`(array_agg(${juniorTurnInbox.source} order by ${juniorTurnInbox.createdAt}))[1]`.mapWith(
          juniorTurnInbox.source,
        ),
      waitKind: juniorTurns.waitKind,
      interrupt: sql<boolean>`bool_or(${juniorTurnInbox.delivery} <> 'defer')`,
      stepSeq: juniorTurns.stepSeq,
      attempts: juniorTurns.attempts,
    })
    .from(juniorTurns)
    .innerJoin(juniorTurnInbox, eq(juniorTurnInbox.turnId, juniorTurns.id))
    .where(
      and(
        eq(juniorTurns.threadId, threadId),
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
        threadId: juniorTurns.threadId,
        stepSeq: juniorTurns.stepSeq,
        attempts: juniorTurns.attempts,
        resumedFrom: sql<
          string[]
        >`coalesce(${juniorTurns.resumedWaitReasons}, '[]'::jsonb)`,
        resumed: sql<boolean>`${juniorTurns.resumedWaitReasons} is not null`,
      });
  const claimed = await executor.transaction(() =>
    withThreadEventLock(executor, turn.threadId, async () => {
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

type CommittableStep = Exclude<
  StepResult,
  { outcome: "failed" | "failed_after_batch" | "history_replaced" }
>;

export async function commitStep(
  {
    executor,
    recordTurnEnd,
    recordTurnsChanged,
  }: Pick<EngineContext, "executor" | "recordTurnEnd" | "recordTurnsChanged">,
  turn: TurnLease & { threadId: string; stepSeq: number },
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
    ...("wait" in step ? { clearedWaitReasons: null } : undefined),
    resumedWaitReasons: null,
    updatedAt: sql`now()`,
  };
  return executor.transaction(() =>
    withThreadEventLock(executor, turn.threadId, async () => {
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
        eq(juniorTurns.threadId, turn.threadId),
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
        turn.threadId,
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
        const cancelled = await cancelOlderWaits({ executor }, turn, wait);
        await recordTurnsChanged({ executor }, turn.threadId);
        return { cancelled };
      }
      return outcome === "waiting" ? "continue" : outcome;
    }),
  );
}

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
    const readAll =
      step.outcome === "waiting_before_request" ||
      (await findUnreadInputs({ executor }, turnId)).every((input) =>
        read.has(input.inputId),
      );
    if (
      readAll &&
      (step.outcome !== "waiting_before_request" ||
        !(await isSuperseded({ executor }, turnId)))
    ) {
      return step.outcome === "completed" ? "completed" : "waiting";
    }
  }
  if (await isSuperseded({ executor }, turnId)) {
    return opensToolBatch(step) ? "batch" : "superseded";
  }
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

function historyReplacementEventKey(turnId: string, stepSeq: number): string {
  return `history_replacement:${turnId}:${stepSeq}`;
}

export async function commitHistoryReplacement(
  { executor }: Pick<EngineContext, "executor">,
  turn: TurnLease & { threadId: string; stepSeq: number },
  replacement: HistoryReplacement,
  historyVersion: number,
): Promise<"continue" | "requeued" | "superseded" | undefined> {
  return executor.transaction(() =>
    withThreadEventLock(executor, turn.threadId, async () => {
      const cursor = await readEventCursor(executor, turn.threadId);
      const current = cursor.historyVersion === historyVersion;
      const superseded = await isSuperseded({ executor }, turn.turnId);
      const released = {
        stepSeq: sql`${juniorTurns.stepSeq} + ${current ? 1 : 0}`,
        attempts: current ? 0 : sql`${juniorTurns.attempts}`,
        ...LEASE_ENDED,
        updatedAt: sql`now()`,
      };
      const fence = and(
        leaseFence(turn),
        eq(juniorTurns.threadId, turn.threadId),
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
        await replaceAgentHistory(executor, turn.threadId, cursor, {
          replacement,
          turnId: turn.turnId,
          idempotencyKey: historyReplacementEventKey(turn.turnId, turn.stepSeq),
        });
      }
      if (superseded) {
        return "superseded";
      }
      return current ? "continue" : "requeued";
    }),
  );
}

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

export async function releaseTurn(
  { executor }: Pick<EngineContext, "executor">,
  lease: TurnLease & { threadId: string },
  {
    discarded,
    delayMs,
  }: { discarded?: AgentTurnUsage | undefined; delayMs?: number } = {},
): Promise<TurnState | undefined> {
  return executor.transaction(() =>
    withThreadEventLock(executor, lease.threadId, async () => {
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
