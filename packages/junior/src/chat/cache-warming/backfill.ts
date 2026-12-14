import type { AppContext } from "@/app/context-types";
import { performance } from "node:perf_hooks";
import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { storedMessageJson } from "@/threads/sql/message-json";
import { isTopLevel, turnBehavior } from "@/threads/kind-behavior";
import { threadKindFromRow } from "@/threads/sql/thread-row";
import type { ThreadKind } from "@/threads/store";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/threads/structured-events";
import { logInfo, withSpan } from "@/chat/logging";
import { isPostgresErrorCode } from "@/db/postgres-error";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import { mapBounded } from "@/fan-out";
import {
  gapSegment,
  IDLE_HORIZON_MS,
  MIN_WARMUP_PREFIX_TOKENS,
  MINUTE_MS,
  NO_REPLY_GAP_MS,
} from "./model";
import {
  ANSWER_TOOL_ENDINGS,
  THREAD_STATE_TTL_MS,
  GLOBAL_GAPS_MAX,
  GLOBAL_GAPS_TTL_MS,
  segmentGapsKey,
  type TurnEnding,
} from "./warmup";

const BACKFILL_KEY = "junior:cache_warming:backfill:work_state:v2";
const BACKFILL_CLAIM_TTL_MS = 60 * MINUTE_MS;
const BACKFILL_DONE_TTL_MS = GLOBAL_GAPS_TTL_MS;
const THREAD_BATCH_SIZE = 10;
const QUERY_CANCELED = "57014";
const BACKFILL_BUDGET_MS = 60_000;
const BACKFILL_GAPS_MAX = GLOBAL_GAPS_MAX / 2;
const BACKFILL_SEGMENTS = new Set(
  [true, false].flatMap((userActor) =>
    [0, 1, 2, 3].map((endedTurns) => historySegment(userActor, endedTurns)),
  ),
);

function historySegment(userActor: boolean, endedTurns: number): string {
  return gapSegment({
    userActor,
    endedTurns,
    workState: "none",
    archived: false,
  });
}

interface ThreadRow {
  conversationId: string;
  kind: ThreadKind | null;
  parentConversationId: string | null;
}

interface EventRow {
  conversationId: string;
  type:
    | "assistant_message"
    | "tool_result"
    | "turn_started"
    | "user_message"
    | "warmup";
  personInstruction: boolean | null;
  personInput: boolean | null;
  stopReason: string | null;
  toolName: string | null;
  startedAtMs: string | null;
  modelId: string | null;
  cacheRead: string | null;
  cacheWrite: string | null;
  warmupAtMs: string | null;
}

export interface ReplayedIdlePeriod {
  segment: string;
  turnEnding: TurnEnding;
  sinceMs: number;
  gapMs: number;
  prefixTokens: number;
  next?: { modelId: string | null; cacheRead: number; cacheWrite: number };
  lastWarmupMs?: number;
}

export type ReplayedToolWait = Omit<
  ReplayedIdlePeriod,
  "segment" | "turnEnding" | "next"
> & {
  next: NonNullable<ReplayedIdlePeriod["next"]>;
};

const inWindow = (windowStartMs: number) =>
  and(
    gte(juniorThreads.lastActivityAt, new Date(windowStartMs)),
    isNull(juniorThreads.transcriptPurgedAt),
  );

const threadColumns = {
  conversationId: juniorThreads.conversationId,
  kind: juniorThreads.kind,
  parentConversationId: juniorThreads.parentConversationId,
};

async function loadThreads(
  app: Pick<AppContext, "sql">,
  windowStartMs: number,
): Promise<ThreadRow[]> {
  return await app.sql
    .db()
    .select(threadColumns)
    .from(juniorThreads)
    .where(inWindow(windowStartMs))
    .orderBy(desc(juniorThreads.lastActivityAt), juniorThreads.conversationId);
}

const isWarmupEvent = and(
  eq(juniorThreadEvents.type, "structured_event"),
  sql`${juniorThreadEvents.payload}->>'namespace' = ${JUNIOR_NATIVE_EVENT_NAMESPACE}`,
  sql`${juniorThreadEvents.payload}->>'name' = 'cache_warmup'`,
);

async function loadEvents(
  app: Pick<AppContext, "sql">,
  conversationIds: string[],
): Promise<EventRow[]> {
  const events = juniorThreadEvents;
  const isUserMessage = sql`${events.type} = 'user_message'`;
  const isTurnStarted = sql`${events.type} = 'turn_started'`;
  const inputName = "input_message";
  const input = alias(events, inputName);
  const hasPersonInput = sql`EXISTS (
    SELECT 1 FROM ${events} AS ${sql.identifier(inputName)}
    WHERE ${input.conversationId} = ${events.conversationId}
      AND ${input.type} = 'message'
      AND (${events.payload}->'inputMessageIds') @> jsonb_build_array(${input.payload}->>'messageId')
      AND (${input.payload}->'meta'->>'source') IN ('slack', 'web')
  )`;
  const isToolResult = sql`${events.type} = 'tool_result'`;
  const isStructuredEvent = sql`${events.type} = 'structured_event'`;
  const messageText = sql`${events.payload}->>'message'`;
  const message = sql`CASE
    WHEN ${events.type} NOT IN ('assistant_message', 'tool_result') THEN NULL
    WHEN ${events.schemaVersion} < 2 THEN ${events.payload}
    WHEN (${events.payload}->'timestamp') IS NOT NULL THEN ${events.payload}
    ELSE ${storedMessageJson(messageText)}
  END`;
  return await app.sql
    .db()
    .select({
      conversationId: events.conversationId,
      type: sql<
        EventRow["type"]
      >`CASE WHEN ${isStructuredEvent} THEN 'warmup' ELSE ${events.type} END`,
      personInstruction: sql<
        boolean | null
      >`CASE WHEN ${isUserMessage} THEN (${events.payload}->'provenance'->'actor'->>'userId') IS NOT NULL END`,
      personInput: sql<
        boolean | null
      >`CASE WHEN ${isTurnStarted} THEN ${hasPersonInput} END`,
      stopReason: sql<string | null>`(${message})->>'stopReason'`,
      toolName: sql<string | null>`(${message})->>'toolName'`,
      startedAtMs: sql<string | null>`(${message})->>'timestamp'`,
      modelId: sql<string | null>`${events.payload}->>'model'`,
      cacheRead: sql<string | null>`${events.payload}->'usage'->>'cacheRead'`,
      cacheWrite: sql<string | null>`${events.payload}->'usage'->>'cacheWrite'`,
      warmupAtMs: sql<
        string | null
      >`CASE WHEN ${isStructuredEvent} THEN (EXTRACT(EPOCH FROM ${events.createdAt}) * 1000)::bigint END`,
    })
    .from(events)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.conversationId, events.conversationId),
    )
    .where(
      and(
        inArray(events.conversationId, conversationIds),
        or(
          eq(events.type, "assistant_message"),
          and(
            isToolResult,
            inArray(
              sql`(${message})->>'toolName'`,
              Object.keys(ANSWER_TOOL_ENDINGS),
            ),
            sql`(${message})->>'isError' IS DISTINCT FROM 'true'`,
          ),
          and(
            isUserMessage,
            sql`(${events.payload}->'provenance'->>'authority') = 'instruction'`,
          ),
          isTurnStarted,
          isWarmupEvent,
        ),
        gte(events.createdAt, juniorThreads.createdAt),
      ),
    )
    .orderBy(events.conversationId, events.seq);
}

interface ChildAgentRow {
  conversationId: string;
  createdAt: Date;
  terminalAt: Date | null;
}

async function loadChildAgents(
  app: Pick<AppContext, "sql">,
  conversationIds: string[],
): Promise<ChildAgentRow[]> {
  const events = juniorThreadEvents;
  const rows = await app.sql
    .db()
    .select({
      conversationId: events.conversationId,
      createdAt: events.createdAt,
      markerId: sql<string | null>`${events.payload}->>'subagentInvocationId'`,
      type: events.type,
    })
    .from(events)
    .where(
      and(
        inArray(events.conversationId, conversationIds),
        inArray(events.type, ["subagent_started", "subagent_ended"]),
      ),
    );
  const endedAt = new Map(
    rows.flatMap((row) =>
      row.type === "subagent_ended" && row.markerId
        ? [[`${row.conversationId}\0${row.markerId}`, row.createdAt] as const]
        : [],
    ),
  );
  return rows.flatMap((row) =>
    row.type === "subagent_started"
      ? [
          {
            conversationId: row.conversationId,
            createdAt: row.createdAt,
            terminalAt:
              endedAt.get(`${row.conversationId}\0${row.markerId}`) ?? null,
          },
        ]
      : [],
  );
}

function replayThread(
  conversation: { kind: ThreadKind; hasParent: boolean },
  events: EventRow[],
  children: readonly ChildAgentRow[],
  nowMs: number,
): { periods: ReplayedIdlePeriod[]; toolWaits: ReplayedToolWait[] } {
  const periods: ReplayedIdlePeriod[] = [];
  const toolWaits: ReplayedToolWait[] = [];
  type Idle = Omit<ReplayedIdlePeriod, "gapMs" | "next"> & {
    waitsOnPendingWork: boolean;
    childRunning: boolean;
  };
  const warmupTimes = events.flatMap((event) =>
    event.type === "warmup" ? [Number(event.warmupAtMs)] : [],
  );
  const lastWarmup = (sinceMs: number, untilMs: number) => {
    const inPeriod = warmupTimes.filter(
      (atMs) => atMs > sinceMs && atMs < untilMs,
    );
    return inPeriod.length > 0
      ? { lastWarmupMs: Math.max(...inPeriod) }
      : undefined;
  };
  const close = (
    { waitsOnPendingWork, childRunning, ...idle }: Idle,
    untilMs: number,
    next?: ReplayedIdlePeriod["next"],
  ) => {
    const gapMs = untilMs - idle.sinceMs;
    if (gapMs <= 0) return;
    if (waitsOnPendingWork && !childRunning && !next) return;
    const period: ReplayedIdlePeriod = { ...idle, gapMs };
    if (next) {
      Object.assign(period, { next }, lastWarmup(idle.sinceMs, untilMs));
    }
    periods.push(period);
  };
  let userActor = false;
  let inTurn = false;
  let personInput = false;
  let endedTurns = 0;
  let lastCallMs: number | undefined;
  let idle: Idle | undefined;
  let waiting: { sinceMs: number; prefixTokens: number } | undefined;
  const answerEndings = new Map<EventRow, TurnEnding>();
  let toolUse: EventRow | undefined;
  for (const event of events) {
    if (event.type === "assistant_message") {
      toolUse = event.stopReason === "toolUse" ? event : undefined;
    }
    const ending =
      event.type === "tool_result" && event.toolName
        ? ANSWER_TOOL_ENDINGS[event.toolName]
        : undefined;
    if (toolUse && ending) answerEndings.set(toolUse, ending);
  }
  for (const event of events) {
    if (event.type === "tool_result" || event.type === "warmup") continue;
    if (event.type === "turn_started") {
      personInput = event.personInput === true;
      continue;
    }
    if (event.type === "user_message") {
      if (!inTurn) {
        userActor = event.personInstruction === true && personInput;
        personInput = false;
        inTurn = true;
      }
      continue;
    }
    const answerEnding = answerEndings.get(event);
    const turnEnding = event.stopReason === "stop" ? "reply" : answerEnding;
    if (event.stopReason !== "toolUse" || answerEnding) inTurn = false;
    const startedAtMs =
      event.startedAtMs === null ? Number.NaN : Number(event.startedAtMs);
    if (!Number.isFinite(startedAtMs)) continue;
    const next = {
      modelId: event.modelId,
      cacheRead: Number(event.cacheRead ?? 0),
      cacheWrite: Number(event.cacheWrite ?? 0),
    };
    if (waiting && startedAtMs > waiting.sinceMs) {
      toolWaits.push({
        ...waiting,
        gapMs: startedAtMs - waiting.sinceMs,
        next,
        ...lastWarmup(waiting.sinceMs, startedAtMs),
      });
    }
    waiting =
      event.stopReason === "toolUse" && !answerEnding
        ? {
            sinceMs: startedAtMs,
            prefixTokens: next.cacheRead + next.cacheWrite,
          }
        : undefined;
    if (event.stopReason === "error" || event.stopReason === "aborted") {
      continue;
    }
    const { cacheRead, cacheWrite } = next;
    if (idle) close(idle, startedAtMs, next);
    idle = undefined;
    if (
      lastCallMs !== undefined &&
      startedAtMs - lastCallMs > THREAD_STATE_TTL_MS
    ) {
      endedTurns = 0;
    }
    lastCallMs = startedAtMs;
    if (turnEnding) {
      const waitsOnPendingWork = turnBehavior({
        ...conversation,
        personInput: userActor,
      }).idleNeedsPendingWork;
      idle = {
        sinceMs: startedAtMs,
        segment: historySegment(userActor, endedTurns),
        turnEnding,
        prefixTokens: cacheRead + cacheWrite,
        waitsOnPendingWork,
        childRunning:
          waitsOnPendingWork &&
          children.some(
            (child) =>
              child.createdAt.getTime() <= startedAtMs &&
              (child.terminalAt === null ||
                child.terminalAt.getTime() > startedAtMs),
          ),
      };
      endedTurns += 1;
    }
  }
  if (idle && nowMs - idle.sinceMs >= IDLE_HORIZON_MS) close(idle, nowMs);
  return { periods, toolWaits };
}

function byThread<Row extends { conversationId: string }>(
  rows: readonly Row[],
): Map<string, Row[]> {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const list = grouped.get(row.conversationId) ?? [];
    list.push(row);
    grouped.set(row.conversationId, list);
  }
  return grouped;
}

export interface HistoryScan {
  periods: ReplayedIdlePeriod[];
  toolWaits: ReplayedToolWait[];
  scanned: number;
  canceledBatches: number;
  budgetExceeded: boolean;
}

async function replayThreads(
  app: Pick<AppContext, "sql">,
  conversations: readonly ThreadRow[],
  args: { windowStartMs: number; nowMs: number; budgetMs: number },
): Promise<HistoryScan> {
  const { windowStartMs, nowMs, budgetMs } = args;
  const startedAt = performance.now();
  const periods: ReplayedIdlePeriod[] = [];
  const toolWaits: ReplayedToolWait[] = [];
  let scanned = 0;
  let canceledBatches = 0;
  let budgetExceeded = false;
  for (let i = 0; i < conversations.length; i += THREAD_BATCH_SIZE) {
    if (i > 0 && performance.now() - startedAt >= budgetMs) {
      budgetExceeded = true;
      break;
    }
    const batch = conversations.slice(i, i + THREAD_BATCH_SIZE);
    let rows: EventRow[];
    let children: ChildAgentRow[];
    try {
      const ids = batch.map((row) => row.conversationId);
      // oxlint-disable-next-line no-await-in-loop -- Load one batch at a time to bound memory.
      [rows, children] = await Promise.all([
        loadEvents(app, ids),
        loadChildAgents(app, ids),
      ]);
    } catch (error) {
      if (!isPostgresErrorCode(error, QUERY_CANCELED)) throw error;
      canceledBatches += 1;
      continue;
    }
    const events = byThread(rows);
    const childrenByParent = byThread(children);
    for (const conversation of batch) {
      const replayed = replayThread(
        {
          kind: threadKindFromRow(conversation),
          hasParent: !isTopLevel({
            parentConversationId:
              conversation.parentConversationId ?? undefined,
          }),
        },
        events.get(conversation.conversationId) ?? [],
        childrenByParent.get(conversation.conversationId) ?? [],
        nowMs,
      );
      const inScanWindow = (period: { sinceMs: number }) =>
        period.sinceMs >= windowStartMs;
      periods.push(...replayed.periods.filter(inScanWindow));
      toolWaits.push(...replayed.toolWaits.filter(inScanWindow));
    }
    scanned += batch.length;
  }
  periods.sort((a, b) => a.sinceMs - b.sinceMs);
  return {
    periods,
    toolWaits,
    scanned,
    canceledBatches,
    budgetExceeded,
  };
}

export async function scanIdlePeriods(
  app: Pick<AppContext, "sql">,
  args: {
    windowStartMs: number;
    nowMs: number;
    budgetMs: number;
  },
): Promise<HistoryScan> {
  return await replayThreads(
    app,
    await loadThreads(app, args.windowStartMs),
    args,
  );
}

function gapsBySegment(
  periods: readonly ReplayedIdlePeriod[],
): Map<string, number[]> {
  const bySegment = new Map<string, number[]>();
  for (const period of periods) {
    if (period.prefixTokens < MIN_WARMUP_PREFIX_TOKENS) continue;
    const list = bySegment.get(period.segment) ?? [];
    list.push(period.gapMs >= IDLE_HORIZON_MS ? NO_REPLY_GAP_MS : period.gapMs);
    bySegment.set(period.segment, list);
  }
  return bySegment;
}

export async function backfillCacheWarmingGaps(
  app: Pick<AppContext, "config" | "sql" | "state">,
  args: {
    nowMs: number;
    budgetMs?: number;
  },
): Promise<void> {
  if (!app.config.cacheWarmingEnabled) return;
  const state = app.state;
  await state.connect();
  if (
    !(await state.setIfNotExists(
      BACKFILL_KEY,
      "running",
      BACKFILL_CLAIM_TTL_MS,
    ))
  ) {
    return;
  }
  await withSpan(
    "cache_warming.backfill",
    "cache_warming.backfill",
    {},
    async (setSpanAttributes) => {
      const segments = [...BACKFILL_SEGMENTS];
      const gapCounts = await mapBounded(
        segments,
        async (segment) =>
          (await state.getList(segmentGapsKey(segment))).length,
      );
      const emptySegments = new Set(
        segments.filter((_segment, index) => gapCounts[index] === 0),
      );
      const { periods, scanned, canceledBatches, budgetExceeded } =
        await scanIdlePeriods(app, {
          windowStartMs: args.nowMs - GLOBAL_GAPS_TTL_MS,
          nowMs: args.nowMs,
          budgetMs: args.budgetMs ?? BACKFILL_BUDGET_MS,
        });
      const bySegment = gapsBySegment(periods);
      const logAttributes = {
        "app.cache_warming.backfill.conversation_count": scanned,
        "app.cache_warming.backfill.canceled_batch_count": canceledBatches,
        "app.cache_warming.backfill.budget_exceeded": budgetExceeded,
      };
      if (scanned === 0 && canceledBatches > 0) {
        logInfo("cache_warming.backfill.not_completed", logAttributes);
        setSpanAttributes({
          ...logAttributes,
          "app.cache_warming.backfill.outcome": "not_completed",
        });
        return;
      }
      let gapCount = 0;
      let segmentCount = 0;
      for (const [segment, gaps] of bySegment) {
        if (!emptySegments.has(segment)) continue;
        const key = segmentGapsKey(segment);
        const newest = gaps.slice(-BACKFILL_GAPS_MAX);
        for (const gapMs of newest) {
          // oxlint-disable-next-line no-await-in-loop -- Append the gaps of a list in time order.
          await state.appendToList(key, gapMs, {
            maxLength: GLOBAL_GAPS_MAX,
            ttlMs: GLOBAL_GAPS_TTL_MS,
          });
        }
        gapCount += newest.length;
        segmentCount += 1;
      }
      await state.set(BACKFILL_KEY, "done", BACKFILL_DONE_TTL_MS);
      const completed = {
        ...logAttributes,
        "app.cache_warming.backfill.gap_count": gapCount,
        "app.cache_warming.backfill.segment_count": segmentCount,
      };
      logInfo("cache_warming.backfill.completed", completed);
      setSpanAttributes({
        ...completed,
        "app.cache_warming.backfill.outcome": "completed",
      });
    },
  );
}
