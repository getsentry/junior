/**
 * Fill of the empty cache warming gap lists from stored history, so warming
 * starts soon after the first deploy. It fills only lists that are empty at
 * its start. History lacks the work and archive state of an idle period, so
 * it fills only unarchived `none` segments. The others fill live, and until
 * then `decideWarmup` uses their `parentGapSegment`.
 */
import type { AppContext } from "@/app/context-types";
import { performance } from "node:perf_hooks";
import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  min,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { storedMessageJson } from "@/chat/conversations/sql/message-json";
import { isTopLevel, turnBehavior } from "@/chat/conversations/kind-behavior";
import { conversationKindFromRow } from "@/chat/conversations/sql/conversation-row";
import type { ConversationKind } from "@/chat/conversations/store";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/chat/conversations/structured-events";
import { getChatConfig } from "@/chat/config";
import { logInfo, withSpan } from "@/chat/logging";
import { isPostgresErrorCode } from "@/db/postgres-error";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import { mapBounded } from "@/chat/fan-out";
import {
  gapSegment,
  IDLE_HORIZON_MS,
  MIN_WARMUP_PREFIX_TOKENS,
  MINUTE_MS,
  NO_REPLY_GAP_MS,
} from "./model";
import {
  ANSWER_TOOL_ENDINGS,
  CONVERSATION_STATE_TTL_MS,
  GLOBAL_GAPS_MAX,
  GLOBAL_GAPS_TTL_MS,
  segmentGapsKey,
  type TurnEnding,
} from "./warmup";

// The key names the segment format. A change of the `gapSegment` keys must
// change it, so that the fill runs again for the new segment lists.
const BACKFILL_KEY = "junior:cache_warming:backfill:work_state:v2";
// A run that fails or is stopped before it marks the install as done holds
// the claim for this long. Then a later heartbeat tries again.
const BACKFILL_CLAIM_TTL_MS = 60 * MINUTE_MS;
// A completed run expires after the gap list TTL. Then a heartbeat checks
// for empty segment lists again, about once a month, for a fresh install and
// for one that has run for a long time. A list that expired while warming was
// off gets history again. Until then a heartbeat makes one state call.
const BACKFILL_DONE_TTL_MS = GLOBAL_GAPS_TTL_MS;
// Each batch is one query, and the SQL statement timeout applies to it. Small
// batches keep each query short and let the budget check run often.
const CONVERSATION_BATCH_SIZE = 10;
// Conversations of one page of a scan that continues across runs.
const CONVERSATION_PAGE_SIZE = 500;
// Postgres `query_canceled`: the statement timeout stopped the query.
const QUERY_CANCELED = "57014";
/**
 * Scan time of one backfill run. The heartbeat gives no deadline. This leaves
 * most of its function time for the writes and the other heartbeat work.
 */
export const BACKFILL_BUDGET_MS = 60_000;
// State lists have no atomic replace, so live recording can append while the
// backfill writes, and each append over `GLOBAL_GAPS_MAX` drops the oldest.
// Writing at most half the list drops live gaps only if more than half a
// list arrives during the write. The model reads a histogram, so order does
// not matter.
const BACKFILL_GAPS_MAX = GLOBAL_GAPS_MAX / 2;
// Each segment that the backfill fills. `gapSegment` puts 3 or more ended
// Turns in one group.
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

interface ConversationRow {
  conversationId: string;
  kind: ConversationKind | null;
  parentConversationId: string | null;
}

interface EventRow {
  conversationId: string;
  /**
   * `tool_result`: only a successful answer tool result. `warmup`: the cost
   * event of one warmup call.
   */
  type:
    | "assistant_message"
    | "tool_result"
    | "turn_started"
    | "user_message"
    | "warmup";
  /** User message instruction: its Actor is a person. */
  personInstruction: boolean | null;
  /** Turn start: a person sent one of its input Messages. */
  personInput: boolean | null;
  stopReason: string | null;
  /** Tool result: the answer tool that returned it. */
  toolName: string | null;
  /** Assistant message: Pi sets it when the model request starts. */
  startedAtMs: string | null;
  modelId: string | null;
  cacheRead: string | null;
  cacheWrite: string | null;
  /** Warmup: when its cost was recorded, just after the call. */
  warmupAtMs: string | null;
}

/** One idle period of the stored history, as live recording would see it. */
export interface ReplayedIdlePeriod {
  segment: string;
  turnEnding: TurnEnding;
  sinceMs: number;
  /** Real time until the call that ended it, or until now. */
  gapMs: number;
  /** Read and write tokens of the call that started it. */
  prefixTokens: number;
  /** The call that ended it. Unset when no call came before now. */
  next?: { modelId: string | null; cacheRead: number; cacheWrite: number };
  /** The last warmup call before the call that ended it, if any. */
  lastWarmupMs?: number;
}

/**
 * One tool wait of the stored history: from a `toolUse` call to the next call
 * of its run, as `tool-wait.ts` records it live.
 */
export type ReplayedToolWait = Omit<
  ReplayedIdlePeriod,
  "segment" | "turnEnding" | "next"
> & {
  next: NonNullable<ReplayedIdlePeriod["next"]>;
};

// A Conversation that had activity in the window. One that started earlier
// still needs its earlier Turns to get its Turn count.
const inWindow = (windowStartMs: number) =>
  and(
    gte(juniorConversations.lastActivityAt, new Date(windowStartMs)),
    isNull(juniorConversations.transcriptPurgedAt),
  );

const conversationColumns = {
  conversationId: juniorConversations.conversationId,
  kind: juniorConversations.kind,
  parentConversationId: juniorConversations.parentConversationId,
};

// Each Conversation in the window, newest first, so a run that stops on its
// budget has the most recent gaps.
async function loadConversations(
  app: Pick<AppContext, "sql">,
  windowStartMs: number,
): Promise<ConversationRow[]> {
  return await app.sql
    .db()
    .select(conversationColumns)
    .from(juniorConversations)
    .where(inWindow(windowStartMs))
    .orderBy(
      desc(juniorConversations.lastActivityAt),
      juniorConversations.conversationId,
    );
}

// The next page of Conversations in the window, in id order. New activity
// does not move a Conversation in this order, so a scan that continues after
// an id reads each Conversation once.
async function loadConversationPage(
  app: Pick<AppContext, "sql">,
  windowStartMs: number,
  afterConversationId: string | undefined,
): Promise<ConversationRow[]> {
  return await app.sql
    .db()
    .select(conversationColumns)
    .from(juniorConversations)
    .where(
      and(
        inWindow(windowStartMs),
        afterConversationId === undefined
          ? undefined
          : gt(juniorConversations.conversationId, afterConversationId),
      ),
    )
    .orderBy(juniorConversations.conversationId)
    .limit(CONVERSATION_PAGE_SIZE);
}

/** Count the Conversations that a history scan from `windowStartMs` reads. */
export async function countHistoryConversations(
  app: Pick<AppContext, "sql">,
  windowStartMs: number,
): Promise<number> {
  const [row] = await app.sql
    .db()
    .select({ count: count() })
    .from(juniorConversations)
    .where(inWindow(windowStartMs));
  return row?.count ?? 0;
}

// Each warmup call appends a `cache_warmup` cost event to its Conversation,
// also a warmup that missed.
const isWarmupEvent = and(
  eq(juniorConversationEvents.type, "structured_event"),
  sql`${juniorConversationEvents.payload}->>'namespace' = ${JUNIOR_NATIVE_EVENT_NAMESPACE}`,
  sql`${juniorConversationEvents.payload}->>'name' = 'cache_warmup'`,
);

/**
 * Return the time of the first recorded warmup call of the install. Warming
 * did not run before it. Unset when no warmup call was recorded.
 */
export async function firstWarmupMs(
  app: Pick<AppContext, "sql">,
): Promise<number | undefined> {
  const [row] = await app.sql
    .db()
    .select({ at: min(juniorConversationEvents.createdAt) })
    .from(juniorConversationEvents)
    .where(isWarmupEvent);
  return row?.at ? row.at.getTime() : undefined;
}

/**
 * Sum the recorded cost of the warmup calls on each UTC day from `start` up
 * to `end`, not included. Warmups of idle periods with no return count too.
 */
export async function warmupCostUsdByDay(
  app: Pick<AppContext, "sql">,
  range: {
    start: string;
    end: string;
  },
): Promise<Record<string, number>> {
  const events = juniorConversationEvents;
  const date = sql<string>`TO_CHAR(${events.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const cost = sql`CASE
    WHEN jsonb_typeof(${events.payload}->'content'->'costUsd') = 'number'
      THEN (${events.payload}->'content'->>'costUsd')::double precision
    ELSE 0
  END`;
  const rows = await app.sql
    .db()
    .select({
      date,
      costUsd: sql<number>`SUM(${cost})::double precision`.mapWith(Number),
    })
    .from(events)
    .where(
      and(
        isWarmupEvent,
        gte(events.createdAt, new Date(range.start)),
        lt(events.createdAt, new Date(range.end)),
      ),
    )
    .groupBy(date);
  return Object.fromEntries(rows.map((row) => [row.date, row.costUsd]));
}

// Agent history stores each model response as an `assistant_message` and
// each instruction of a Turn as a `user_message`. Schema version 2 keeps the
// message fields in a JSON string, version 1 keeps them in the payload.
// A fork copies the rows of its source with their old times, so rows from
// before the Conversation was created are skipped.
async function loadEvents(
  app: Pick<AppContext, "sql">,
  conversationIds: string[],
): Promise<EventRow[]> {
  const events = juniorConversationEvents;
  const isUserMessage = sql`${events.type} = 'user_message'`;
  const isTurnStarted = sql`${events.type} = 'turn_started'`;
  // A person's input Message stores its Slack or web Source. Parent agent
  // and Event input does not. A Slack Automation dispatch does, but its
  // Actor is not a person.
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
  // Newer rows keep the fields that replay reads as payload keys. Older rows
  // keep them only in the message string. The fields that replay reads have
  // no Unicode escapes, so the cast keeps their values.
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
      juniorConversations,
      eq(juniorConversations.conversationId, events.conversationId),
    )
    .where(
      and(
        inArray(events.conversationId, conversationIds),
        or(
          eq(events.type, "assistant_message"),
          // Live recording ends the Turn only after an answer tool succeeds.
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
        gte(events.createdAt, juniorConversations.createdAt),
      ),
    )
    .orderBy(events.conversationId, events.seq);
}

interface ChildAgentRow {
  /** The parent Conversation. */
  conversationId: string;
  createdAt: Date;
  terminalAt: Date | null;
}

// The child agent work of a batch, from each parent's `subagent_started`
// and `subagent_ended` markers. Live recording starts an Automation idle
// period only while a child agent still runs.
async function loadChildAgents(
  app: Pick<AppContext, "sql">,
  conversationIds: string[],
): Promise<ChildAgentRow[]> {
  const events = juniorConversationEvents;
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

/**
 * Replay the model calls of one Conversation as the live recorders see them,
 * and return each idle period and tool wait. An idle period starts at a call
 * that ends the Turn, and a tool wait at any other `toolUse` call. Both times
 * are the stored assistant message `timestamp`, which Pi sets when the
 * request starts: the closest stored time to the recorder's clock.
 */
function replayConversation(
  conversation: { kind: ConversationKind; hasParent: boolean },
  events: EventRow[],
  children: readonly ChildAgentRow[],
  nowMs: number,
): { periods: ReplayedIdlePeriod[]; toolWaits: ReplayedToolWait[] } {
  const periods: ReplayedIdlePeriod[] = [];
  const toolWaits: ReplayedToolWait[] = [];
  // `waitsOnPendingWork`: an Automation Turn, whose idle period live
  // recording starts only while a child agent or a Watch can start a later
  // Turn.
  type Idle = Omit<ReplayedIdlePeriod, "gapMs" | "next"> & {
    waitsOnPendingWork: boolean;
    childRunning: boolean;
  };
  // A warmup runs only while the Conversation waits, so one between the
  // start and the end of a period ran in that period. A warmup whose cost
  // was recorded after the end does not count.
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
    // An Automation run has its own Conversation, so only a child agent or a
    // Watch starts a later Turn. History has no Watches: a later Turn without
    // a running child stands for one.
    if (waitsOnPendingWork && !childRunning && !next) return;
    const period: ReplayedIdlePeriod = { ...idle, gapMs };
    if (next) {
      Object.assign(period, { next }, lastWarmup(idle.sinceMs, untilMs));
    }
    periods.push(period);
  };
  let userActor = false;
  // Live recording takes the Actor when the Turn starts. A later instruction
  // in the same Turn is steering and does not change it.
  let inTurn = false;
  // Whether a person sent the next Turn, from its stored Turn start.
  let personInput = false;
  let endedTurns = 0;
  let lastCallMs: number | undefined;
  let idle: Idle | undefined;
  // History does not show where a run ended, so a run that stopped during
  // its tools continues with the first call of a later run. That gap is
  // hours long, and `idlePeriodSavings` skips a gap that warming never pays
  // for.
  let waiting: { sinceMs: number; prefixTokens: number } | undefined;
  // The ending of each answer tool call that succeeded. Its result follows
  // the call.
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
        // `agent/index.ts` counts a Turn as a person's only when a person
        // sent it. A parent agent's task has the person's Actor.
        userActor = event.personInstruction === true && personInput;
        personInput = false;
        inTurn = true;
      }
      continue;
    }
    // An answer tool call ends the Turn like a final response.
    const answerEnding = answerEndings.get(event);
    const turnEnding = event.stopReason === "stop" ? "reply" : answerEnding;
    // Pi continues the Turn only after a tool call.
    if (event.stopReason !== "toolUse" || answerEnding) inTurn = false;
    // `Number(null)` is 0, so check for a missing time first.
    const startedAtMs =
      event.startedAtMs === null ? Number.NaN : Number(event.startedAtMs);
    if (!Number.isFinite(startedAtMs)) continue;
    const next = {
      modelId: event.modelId,
      cacheRead: Number(event.cacheRead ?? 0),
      cacheWrite: Number(event.cacheWrite ?? 0),
    };
    // The tool wait recorder also counts a failed or stopped request.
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
    // The idle period recorder skips failed and stopped requests.
    if (event.stopReason === "error" || event.stopReason === "aborted") {
      continue;
    }
    const { cacheRead, cacheWrite } = next;
    if (idle) close(idle, startedAtMs, next);
    idle = undefined;
    // The Conversation state expired, so the recorder starts the Turn count
    // again.
    if (
      lastCallMs !== undefined &&
      startedAtMs - lastCallMs > CONVERSATION_STATE_TTL_MS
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
  // An idle period that is still in its horizon has no gap yet.
  if (idle && nowMs - idle.sinceMs >= IDLE_HORIZON_MS) close(idle, nowMs);
  return { periods, toolWaits };
}

function byConversation<Row extends { conversationId: string }>(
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

/** Idle periods of a history scan, and how much of the history it read. */
export interface HistoryScan {
  periods: ReplayedIdlePeriod[];
  toolWaits: ReplayedToolWait[];
  scanned: number;
  canceledBatches: number;
  budgetExceeded: boolean;
}

// Replay the Conversations batch by batch until the budget is used, and
// return the idle periods that started in the window, oldest first.
async function replayConversations(
  app: Pick<AppContext, "sql">,
  conversations: readonly ConversationRow[],
  args: { windowStartMs: number; nowMs: number; budgetMs: number },
): Promise<HistoryScan & { lastConversationId?: string }> {
  const { windowStartMs, nowMs, budgetMs } = args;
  const startedAt = performance.now();
  const periods: ReplayedIdlePeriod[] = [];
  const toolWaits: ReplayedToolWait[] = [];
  let scanned = 0;
  let canceledBatches = 0;
  let budgetExceeded = false;
  let lastConversationId: string | undefined;
  for (let i = 0; i < conversations.length; i += CONVERSATION_BATCH_SIZE) {
    if (i > 0 && performance.now() - startedAt >= budgetMs) {
      budgetExceeded = true;
      break;
    }
    const batch = conversations.slice(i, i + CONVERSATION_BATCH_SIZE);
    lastConversationId = batch.at(-1)!.conversationId;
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
      // A batch with too much history for one query is skipped. The budget
      // check still stops the scan in time.
      if (!isPostgresErrorCode(error, QUERY_CANCELED)) throw error;
      canceledBatches += 1;
      continue;
    }
    const events = byConversation(rows);
    const childrenByParent = byConversation(children);
    for (const conversation of batch) {
      const replayed = replayConversation(
        {
          kind: conversationKindFromRow(conversation),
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
    lastConversationId,
  };
}

/**
 * Replay the stored history of each Conversation with activity since
 * `windowStartMs`, newest first, and return its idle periods that started in
 * the window, oldest first. The scan stops before the next batch when the
 * budget is used. The budget uses the monotonic clock, not `nowMs`.
 */
export async function scanIdlePeriods(
  app: Pick<AppContext, "sql">,
  args: {
    windowStartMs: number;
    nowMs: number;
    budgetMs: number;
  },
): Promise<HistoryScan> {
  const { lastConversationId: _, ...scan } = await replayConversations(
    app,
    await loadConversations(app, args.windowStartMs),
    args,
  );
  return scan;
}

/** One part of a history scan that continues across runs. */
export interface HistoryScanSlice extends HistoryScan {
  /** Continue after this Conversation. Unset when the slice read none. */
  lastConversationId?: string;
  /** No Conversation is left after this slice. */
  complete: boolean;
}

/**
 * Replay the next Conversations in id order after `afterConversationId`,
 * until the budget is used, as `scanIdlePeriods` does. Continue with the
 * returned `lastConversationId` until the slice is `complete`.
 */
export async function scanIdlePeriodSlice(
  app: Pick<AppContext, "sql">,
  args: {
    windowStartMs: number;
    nowMs: number;
    budgetMs: number;
    afterConversationId?: string;
  },
): Promise<HistoryScanSlice> {
  const page = await loadConversationPage(
    app,
    args.windowStartMs,
    args.afterConversationId,
  );
  const scan = await replayConversations(app, page, args);
  return {
    ...scan,
    complete: !scan.budgetExceeded && page.length < CONVERSATION_PAGE_SIZE,
  };
}

// Live recording records gaps only for idle periods that it could warm. The
// stored usage gives the prefix size, so periods with a prefix below
// `MIN_WARMUP_PREFIX_TOKENS` are skipped. The model, cache retention, and
// snapshot size of the request are not checked: this assumes that reply
// timing does not depend on them.
function gapsBySegment(
  periods: readonly ReplayedIdlePeriod[],
): Map<string, number[]> {
  const bySegment = new Map<string, number[]>();
  for (const period of periods) {
    if (period.prefixTokens < MIN_WARMUP_PREFIX_TOKENS) continue;
    const list = bySegment.get(period.segment) ?? [];
    // The horizon message records no reply before a later reply can.
    list.push(period.gapMs >= IDLE_HORIZON_MS ? NO_REPLY_GAP_MS : period.gapMs);
    bySegment.set(period.segment, list);
  }
  return bySegment;
}

/**
 * Fill each empty cache warming gap list from stored history. The heartbeat
 * calls it each minute; after a run completes, a call makes one state
 * request until the completed run expires. A run that uses its budget writes
 * what it has and completes, because a run that cannot finish would
 * otherwise retry each hour.
 */
export async function backfillCacheWarmingGaps(
  app: Pick<AppContext, "sql" | "state">,
  args: {
    nowMs: number;
    budgetMs?: number;
  },
): Promise<void> {
  if (!getChatConfig().cacheWarmingEnabled) return;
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
      // Check before the scan, so live gaps that arrive during the scan do
      // not stop the fill. A list that has gaps now has live gaps, or gaps
      // from a run that failed while it wrote. Both are kept as they are.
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
      // Only canceled queries: no history was read. The claim expires, and a
      // later heartbeat tries again.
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
