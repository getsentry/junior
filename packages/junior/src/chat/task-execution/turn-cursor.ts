/**
 * Internal turn cursor storage for `checkpoint.ts`.
 *
 * Callers outside `task-execution/` should use `checkpoint.ts` only.
 * These records track one turn across auth pauses, timeout slices, and
 * completion. Full Pi messages live in SQL conversation events; this store
 * keeps resume metadata and a committed `seq` cursor into
 * `junior_conversation_events`.
 */
import type { AppContext } from "@/app/context-types";
import {
  actorSchema,
  sourceSchema,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { piMessageSchema, type PiMessage } from "@/core/model/pi-messages";
import { toStoredSlackActor, type Actor } from "@/chat/actor";
import {
  credentialSubjectSchema,
  type CredentialSubject,
} from "@/chat/credentials/context";
import {
  instructionActors,
  instructionProvenanceFor,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import {
  commitMessages,
  loadTurnProjection,
  type StoredProjection,
} from "@/chat/conversations/projection";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import { projectConversationEvents } from "@/chat/pi/conversation-events";
import type { AgentTurnUsage } from "@/core/usage";
import { getStateValues } from "@/chat/state/adapter";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import type {
  Conversation,
  ConversationExecution,
  ConversationRunMetrics,
  ConversationStore,
} from "@/chat/conversations/store";
import { withSpan } from "@/chat/logging";
import { loadTurnStart } from "@/chat/conversations/turn-lifecycle";
import { traceContextSchema, type TraceContext } from "./state";
import { turnWatchSchema, type TurnWatch } from "@/chat/events/watch-creator";
import {
  turnCursorIndexKey,
  turnCursorKey,
  turnCursorMutationKey,
} from "./turn-cursor-keys";

const TURN_CURSOR_SCHEMA_VERSION = 2;
const TURN_CURSOR_RESUME_TTL_MS = 24 * 60 * 60 * 1000;
const TURN_CURSOR_TERMINAL_TTL_MS = 60 * 60 * 1000;
const TURN_CURSOR_MUTATION_LOCK_WAIT_MS = 10_000;

async function withTurnCursorMutation<T>(
  app: Pick<AppContext, "state">,
  conversationId: string,
  turnId: string,
  run: (fence: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const state = app.state;
  await state.connect();
  const result = await withLock(
    state,
    turnCursorMutationKey(conversationId, turnId),
    async (lock) => await run(async () => await fenceLock(state, lock)),
    {
      keepAlive: true,
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: TURN_CURSOR_MUTATION_LOCK_WAIT_MS,
    },
  );
  if (!result.acquired) {
    throw new Error(`Could not acquire turn cursor lock for ${turnId}`);
  }
  return result.value;
}

/**
 * Read this Turn's own totals. A newer Turn can own the latest Conversation
 * metrics while this Turn is paused, so fall back to this Turn's metric rows.
 */
async function executionMetricsForTurn(
  conversationStore: ConversationStore,
  conversation: Conversation | undefined,
  turnId: string,
): Promise<ConversationRunMetrics | undefined> {
  if (!conversation) return undefined;
  if (conversation.executionMetrics?.runId === turnId) {
    return conversation.executionMetrics;
  }
  return await conversationStore.getRunMetrics({
    conversationId: conversation.conversationId,
    runId: turnId,
  });
}

/** Keep only keys whose value is defined. */
function definedProps<T extends Record<string, unknown>>(
  values: T,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

type TurnStatus = "running" | "paused" | "completed" | "failed" | "abandoned";

/** A completed, failed, or abandoned Turn never runs again. */
function isFinishedTurnState(state: TurnStatus): boolean {
  return state === "completed" || state === "failed" || state === "abandoned";
}

/** A running or paused write reached a Turn that already finished. */
export class TurnAlreadyFinishedError extends Error {
  readonly state: TurnStatus;

  constructor(turnId: string, state: TurnStatus) {
    super(`Turn ${turnId} already finished as ${state}`);
    this.name = "TurnAlreadyFinishedError";
    this.state = state;
  }
}

export type AgentTurnSurface = "slack" | "api" | "scheduler" | "internal";

export type TurnPauseReason = "timeout" | "auth" | "yield" | "retry";
export type AgentDispatchOutcome = "blocked" | "completed" | "failed";

interface ConversationMessageProjection {
  messages: PiMessage[];
  provenance: ConversationMessageProvenance[];
  seqs: number[];
}

export interface TurnRecord {
  /**
   * Actor that started this Turn; absent only on stored legacy cursors.
   *
   * TODO(dcramer): Make this field required after no deployed Turn cursor can
   * omit Actor.
   */
  actor?: Actor | undefined;
  /** Identity id of `actor`, the Actor that started this Turn. */
  actorIdentityId?: string | undefined;
  channelName?: string | undefined;
  /** Delegated subject the Turn started with. Resume must verify it again. */
  credentialSubject?: CredentialSubject | undefined;
  /** The Watch that started the Turn (`readTurnWatch`), kept for resume. */
  watch?: TurnWatch | undefined;
  schemaVersion: 2;
  version: number;
  conversationId: string;
  cumulativeDurationMs: number;
  /** Tool calls charged to this turn; survives history replacement. */
  cumulativeToolCallCount?: number | undefined;
  cumulativeUsage?: AgentTurnUsage | undefined;
  /** The turn limit already blocked one step; survives history replacement. */
  turnLimitWrappedUp?: boolean | undefined;
  /**
   * The Turn's prompt is in its committed history. A slice that paused
   * before its prompt has saved Turn messages, such as steering or an
   * authorization note, but still adds the prompt when it resumes.
   */
  promptSaved?: boolean | undefined;
  /** Times recovery resumed this turn after its worker stopped checking in. */
  lostWorkerResumeCount?: number | undefined;
  dispatchId?: string | undefined;
  dispatchOutcome?: AgentDispatchOutcome | undefined;
  /** Provider-owned identifier returned after visible delivery is accepted. */
  resultMessageId?: string | undefined;
  errorMessage?: string | undefined;
  lastProgressAtMs: number;
  piMessages: PiMessage[];
  /** Per-message provenance aligned one-to-one with `piMessages`. */
  piMessageProvenance: ConversationMessageProvenance[];
  /** Event seq of each message in `piMessages`. */
  piMessageSeqs: number[];
  /**
   * Event-store projection this record was read from. Absent on records that
   * a write returns. A checkpoint passes it so its commit reads only later
   * events.
   */
  storedProjection?: StoredProjection;
  /**
   * All distinct actors annotated on this run's committed instruction-authority
   * messages, in first-seen order. Derived from committed provenance so a
   * summary-only history replacement cannot erase them. It never grants authority or
   * replaces the singular execution actor, which is rebuilt at resume.
   */
  actors: Actor[];
  resumeReason?: TurnPauseReason | undefined;
  /** Input that started this Turn. */
  source: Source;
  resumedFromSliceId?: number | undefined;
  turnId: string;
  sliceId: number;
  startedAtMs: number;
  state: TurnStatus;
  surface?: AgentTurnSurface | undefined;
  /** Trace of the first saved slice. Resumed slices continue it. */
  traceContext?: TraceContext | undefined;
  updatedAtMs: number;
}

export interface TurnSummary {
  schemaVersion: 2;
  conversationId: string;
  dispatchId?: string | undefined;
  dispatchOutcome?: AgentDispatchOutcome | undefined;
  /** Provider-owned identifier returned after visible delivery is accepted. */
  resultMessageId?: string | undefined;
  resumeReason?: TurnPauseReason | undefined;
  turnId: string;
  sliceId: number;
  state: TurnStatus;
  surface?: AgentTurnSurface | undefined;
  updatedAtMs: number;
  version: number;
}

interface StoredTurnRecord extends Omit<
  TurnRecord,
  | "actors"
  | "channelName"
  | "cumulativeDurationMs"
  | "cumulativeUsage"
  | "piMessages"
  | "piMessageProvenance"
  | "piMessageSeqs"
> {
  /** Redis field kept for deployed workers that still read publishExternally. */
  publishExternally?: boolean | undefined;
  /**
   * Redis field kept for deployed workers that still find the Turn start with
   * it. Current workers use the Turn's `turn_started` event.
   */
  turnStartSeq?: number | undefined;
  /**
   * `seq` of the last event in `junior_conversation_events` whose projection reproduces
   * this record's committed Pi messages; -1 when nothing was committed.
   */
  committedSeq: number;
  /** History version that owns `committedSeq`. */
  historyVersion?: number | undefined;
  /**
   * Old cursors can contain model context that SQL did not retain. Parse the
   * field so those cursors remain readable, but do not add it back during
   * resume. Adding it would rewrite the committed history prefix.
   */
  runtimeContext?: PiMessage[] | undefined;
}

const turnStatusSchema = z.enum([
  "running",
  "paused",
  "completed",
  "failed",
  "abandoned",
]) satisfies z.ZodType<TurnStatus>;

const turnSurfaceSchema = z.enum([
  "slack",
  "api",
  "scheduler",
  "internal",
]) satisfies z.ZodType<AgentTurnSurface>;

const turnPauseReasonSchema = z.enum([
  "timeout",
  "auth",
  "yield",
  "retry",
]) satisfies z.ZodType<TurnPauseReason>;

const nonNegativeNumberSchema = z.number().finite().nonnegative();
const seqCursorSchema = z.number().int().min(-1);

/** Thin recovery projection stored per conversation. Reporting reads SQL. */
const storedTurnSummarySchema = z
  .object({
    schemaVersion: z.literal(TURN_CURSOR_SCHEMA_VERSION),
    version: z.number().int().nonnegative(),
    conversationId: z.string().min(1),
    dispatchId: z.string().min(1).optional(),
    dispatchOutcome: z.enum(["blocked", "completed", "failed"]).optional(),
    resultMessageId: z.string().min(1).optional(),
    resumeReason: turnPauseReasonSchema.optional(),
    turnId: z.string().min(1),
    sliceId: z.number().int().nonnegative(),
    state: turnStatusSchema,
    surface: turnSurfaceSchema.optional(),
    updatedAtMs: nonNegativeNumberSchema,
  })
  .strip() satisfies z.ZodType<TurnSummary>;

/** Full resume cursor stored for one turn. */
const storedTurnRecordSchema = z
  .object({
    // TODO(dcramer): Require Actor after no deployed Turn cursor can omit it.
    actor: actorSchema.optional(),
    actorIdentityId: z.string().min(1).optional(),
    schemaVersion: z.literal(TURN_CURSOR_SCHEMA_VERSION),
    version: z.number().int().nonnegative(),
    conversationId: z.string().min(1),
    credentialSubject: credentialSubjectSchema.optional(),
    watch: turnWatchSchema.optional(),
    dispatchId: z.string().min(1).optional(),
    dispatchOutcome: z.enum(["blocked", "completed", "failed"]).optional(),
    resultMessageId: z.string().min(1).optional(),
    lastProgressAtMs: nonNegativeNumberSchema,
    resumeReason: turnPauseReasonSchema.optional(),
    publishExternally: z.boolean().optional(),
    turnStartSeq: seqCursorSchema.optional(),
    source: sourceSchema,
    resumedFromSliceId: z.number().int().nonnegative().optional(),
    turnId: z.string().min(1),
    sliceId: z.number().int().nonnegative(),
    startedAtMs: nonNegativeNumberSchema,
    state: turnStatusSchema,
    surface: turnSurfaceSchema.optional(),
    traceContext: traceContextSchema,
    updatedAtMs: nonNegativeNumberSchema,
    committedSeq: seqCursorSchema,
    historyVersion: z.number().int().nonnegative().optional(),
    errorMessage: z.string().optional(),
    cumulativeToolCallCount: z.number().int().nonnegative().optional(),
    turnLimitWrappedUp: z.boolean().optional(),
    promptSaved: z.boolean().optional(),
    lostWorkerResumeCount: z.number().int().nonnegative().optional(),
    runtimeContext: z.array(piMessageSchema).optional(),
  })
  .strip() satisfies z.ZodType<StoredTurnRecord>;

function conversationExecutionFromSummary(
  summary: TurnSummary,
): ConversationExecution {
  const status =
    summary.state === "completed" || summary.state === "abandoned"
      ? "idle"
      : summary.state;
  return {
    status,
    runId: summary.turnId,
    updatedAtMs: summary.updatedAtMs,
  };
}

function sessionLogActor(
  actor: Actor | undefined,
): ReturnType<typeof toStoredSlackActor> | undefined {
  return actor?.platform === "slack" ? toStoredSlackActor(actor) : undefined;
}

function parseTurnRecord(value: unknown): StoredTurnRecord {
  return storedTurnRecordSchema.parse(value);
}

function parseTurnSummary(value: unknown): TurnSummary {
  return storedTurnSummarySchema.parse(value);
}

function storeTurnSummary(summary: TurnSummary) {
  return storedTurnSummarySchema.parse(summary);
}

function turnCursorTtlMs(state: TurnStatus, ttlMs?: number): number {
  if (ttlMs !== undefined) {
    return Math.max(1, ttlMs);
  }
  return state === "running" || state === "paused"
    ? TURN_CURSOR_RESUME_TTL_MS
    : TURN_CURSOR_TERMINAL_TTL_MS;
}

/**
 * The per-conversation recovery index holds many turns. Keep it on the resume
 * window so a terminal write cannot expire unfinished siblings still under a
 * resume lease. Explicit ttl overrides (tests) still win.
 */
function turnCursorIndexTtlMs(ttlMs?: number): number {
  return Math.max(1, ttlMs ?? TURN_CURSOR_RESUME_TTL_MS);
}

function projectTurnSummary(record: StoredTurnRecord): TurnSummary {
  return parseTurnSummary(record);
}

async function appendTurnSummary(
  app: Pick<AppContext, "state">,
  summary: TurnSummary,
  ttlMs: number,
): Promise<void> {
  const stateAdapter = app.state;
  await stateAdapter.appendToList(
    turnCursorIndexKey(summary.conversationId),
    storeTurnSummary(summary),
    { ttlMs },
  );
}

/** Store run summary metadata in the configured conversation store. */
async function recordConversationActivityMetadata(
  app: Pick<AppContext, "stores">,
  args: {
    /** Live execution actor for SQL dual-write only; never stored in Redis. */
    actor?: Actor | undefined;
    /** Identity of the Turn Actor, for the Turn's metric rows. */
    actorIdentityId?: string | undefined;
    conversationStore?: ConversationStore | undefined;
    destination?: Destination | undefined;
    /** Confirmed destination visibility; omit when unavailable. */
    destinationVisibility?: ConversationPrivacy | undefined;
    nowMs: number;
    /**
     * Structured inbound Source for SQL conversation metadata.
     * Named `source` here to match the checkpoint write API; mapped to the
     * conversation store's `sessionSource` field below because that store also
     * has a separate coarse `source` enum (slack/api/scheduler/...).
     */
    source?: Source | undefined;
    summary: TurnSummary & {
      channelName?: string | undefined;
      cumulativeDurationMs: number;
      cumulativeUsage?: AgentTurnUsage | undefined;
      startedAtMs: number;
    };
  },
): Promise<void> {
  const conversationStore = args.conversationStore ?? app.stores.conversations;
  const conversation = await conversationStore.get({
    conversationId: args.summary.conversationId,
  });
  const hasParent = Boolean(conversation?.parentConversationId);
  // Destination and Actor stay off Redis cursor payloads. Source is stored on
  // the Turn. Callers also pass it here for the SQL Conversation write.
  // Conversations with a parent keep no Destination.
  const destination = hasParent ? undefined : args.destination;
  // Root dual-write requires a destination on first create. Cursor-only writes
  // without destination stay Redis-only until a real root upsert lands.
  if (!hasParent && !destination && !conversation) {
    return;
  }
  // Only derive ConversationSource when routing is known. Abandon/fail no longer
  // carry nested destination, and SQL coalesce(excluded, existing) would otherwise
  // overwrite a durable `local` source with surface `internal`.
  // Prefer the typed session Source branch when present so web/dashboard turns
  // are not collapsed to local just because delivery uses a local destination.
  const activitySource = hasParent
    ? "internal"
    : args.source?.kind === "web"
      ? "web"
      : destination?.platform === "local"
        ? "local"
        : destination
          ? args.summary.surface
          : undefined;
  await conversationStore.recordActivity({
    activityAtMs: args.summary.updatedAtMs,
    channelName: args.summary.channelName,
    conversationId: args.summary.conversationId,
    destination,
    nowMs: args.nowMs,
    actor: sessionLogActor(args.actor),
    ...definedProps({ source: activitySource }),
    ...(args.source ? { sessionSource: args.source } : undefined),
    visibility: hasParent ? undefined : args.destinationVisibility,
  });
  await conversationStore.recordExecution({
    actorIdentityId: args.actorIdentityId,
    channelName: args.summary.channelName,
    conversationId: args.summary.conversationId,
    createdAtMs: args.summary.startedAtMs,
    destination,
    execution: conversationExecutionFromSummary(args.summary),
    lastActivityAtMs: args.summary.updatedAtMs,
    metrics: {
      durationMs: args.summary.cumulativeDurationMs,
      ...(args.summary.cumulativeUsage
        ? { usage: args.summary.cumulativeUsage }
        : undefined),
    },
    actor: sessionLogActor(args.actor),
    ...definedProps({ source: activitySource }),
    updatedAtMs: args.nowMs,
    visibility: hasParent ? undefined : args.destinationVisibility,
  });
}

/** SQL-backed conversation metrics attached when materializing a turn cursor. */
interface ConversationRuntimeMetrics {
  channelName?: string | undefined;
  cumulativeDurationMs?: number | undefined;
  cumulativeUsage?: AgentTurnUsage | undefined;
}

// A deployed worker that predates `promptSaved` writes `turnStartSeq` only
// once the prompt is saved.
function storedPromptSaved(stored: StoredTurnRecord): boolean | undefined {
  return stored.promptSaved ?? (stored.turnStartSeq !== undefined || undefined);
}

function materializeTurnRecord(
  stored: StoredTurnRecord,
  piProjection: ConversationMessageProjection,
  runtimeMetrics?: ConversationRuntimeMetrics,
): TurnRecord {
  return {
    ...definedProps({ actor: stored.actor }),
    schemaVersion: stored.schemaVersion,
    source: stored.source,
    version: stored.version,
    conversationId: stored.conversationId,
    turnId: stored.turnId,
    sliceId: stored.sliceId,
    state: stored.state,
    startedAtMs: stored.startedAtMs,
    lastProgressAtMs: stored.lastProgressAtMs,
    updatedAtMs: stored.updatedAtMs,
    piMessages: piProjection.messages,
    piMessageProvenance: piProjection.provenance,
    piMessageSeqs: piProjection.seqs,
    actors: instructionActors(piProjection.provenance),
    cumulativeDurationMs: runtimeMetrics?.cumulativeDurationMs ?? 0,
    ...definedProps({
      actorIdentityId: stored.actorIdentityId,
      channelName: runtimeMetrics?.channelName,
      credentialSubject: stored.credentialSubject,
      watch: stored.watch,
      cumulativeToolCallCount: stored.cumulativeToolCallCount,
      turnLimitWrappedUp: stored.turnLimitWrappedUp,
      promptSaved: storedPromptSaved(stored),
      lostWorkerResumeCount: stored.lostWorkerResumeCount,
      cumulativeUsage: runtimeMetrics?.cumulativeUsage,
      dispatchId: stored.dispatchId,
      dispatchOutcome: stored.dispatchOutcome,
      errorMessage: stored.errorMessage,
      resumeReason: stored.resumeReason,
      resultMessageId: stored.resultMessageId,
      resumedFromSliceId: stored.resumedFromSliceId,
      surface: stored.surface,
      traceContext: stored.traceContext,
    }),
  };
}

/** Read only the stored metadata record without materializing transcript logs. */
async function getStoredTurnRecord(
  app: Pick<AppContext, "state">,
  conversationId: string,
  turnId: string,
): Promise<StoredTurnRecord | undefined> {
  const stateAdapter = app.state;
  await stateAdapter.connect();
  const value = await stateAdapter.get(turnCursorKey(conversationId, turnId));
  return value == null ? undefined : parseTurnRecord(value);
}

/** The fields of a stored Turn cursor that need no Turn history. */
export type StoredTurnFields = Pick<
  StoredTurnRecord,
  "dispatchId" | "source" | "state" | "surface"
>;

/**
 * Read several stored Turn cursors in one state read, without their Turn
 * history. A missing cursor gives `undefined`.
 */
export async function getStoredTurnFields(
  app: Pick<AppContext, "config" | "state">,
  turns: ReadonlyArray<{ conversationId: string; turnId: string }>,
): Promise<Array<StoredTurnFields | undefined>> {
  const stateAdapter = app.state;
  await stateAdapter.connect();
  const values = await getStateValues(
    stateAdapter,
    turns.map((turn) => turnCursorKey(turn.conversationId, turn.turnId)),
  );
  return values.map((value) =>
    value == null ? undefined : parseTurnRecord(value),
  );
}

/** Read a materialized turn cursor for resume and history loading. */
async function materializeStoredTurnRecord(
  app: Pick<AppContext, "state" | "stores">,
  conversationId: string,
  turnId: string,
  followCurrentReplacement: boolean,
): Promise<TurnRecord | undefined> {
  const parsed = await getStoredTurnRecord(app, conversationId, turnId);
  if (!parsed) {
    return undefined;
  }

  const pinnedProjection = await loadTurnProjection(app, {
    conversationId,
    committedSeq: parsed.committedSeq,
    // Unfinished records include the current-epoch tail so parked input
    // appended after the last safe boundary stays model-visible on resume.
    includeTail: parsed.state === "running" || parsed.state === "paused",
  });
  if (!pinnedProjection) {
    return undefined;
  }
  const eventStore = app.stores.events;
  const currentHistoryVersion =
    await eventStore.loadCurrentHistoryVersion(conversationId);
  const followsReplacement =
    followCurrentReplacement &&
    (parsed.state === "running" || parsed.state === "paused") &&
    parsed.historyVersion !== undefined &&
    parsed.historyVersion !== currentHistoryVersion;
  const piProjection = followsReplacement
    ? projectConversationEvents(
        await eventStore.loadCurrentHistory(conversationId),
      )
    : pinnedProjection;

  const conversationStore = app.stores.conversations;
  const conversation = await conversationStore.get({ conversationId });
  const executionMetrics = await executionMetricsForTurn(
    conversationStore,
    conversation,
    turnId,
  );
  const record = materializeTurnRecord(parsed, piProjection, {
    channelName: conversation?.channelName,
    cumulativeDurationMs: executionMetrics?.durationMs,
    cumulativeUsage: executionMetrics?.usage,
  });
  return followsReplacement
    ? record
    : { ...record, storedProjection: pinnedProjection };
}

/** Read a turn record pinned to the history version containing its checkpoint. */
export async function getTurnRecord(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  conversationId: string,
  turnId: string,
): Promise<TurnRecord | undefined> {
  return await materializeStoredTurnRecord(app, conversationId, turnId, false);
}

/** Read a turn cursor for resume, following a newer committed replacement while unfinished. */
export async function getTurnRecordForResume(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  conversationId: string,
  turnId: string,
): Promise<TurnRecord | undefined> {
  return await materializeStoredTurnRecord(app, conversationId, turnId, true);
}

/** Build the storage record that advances optimistic resume versioning. */
function buildStoredRecord(args: {
  actor?: Actor | undefined;
  actorIdentityId?: string | undefined;
  conversationId: string;
  credentialSubject?: CredentialSubject | undefined;
  watch?: TurnWatch | undefined;
  dispatchId?: string | undefined;
  dispatchOutcome?: AgentDispatchOutcome | undefined;
  resultMessageId?: string | undefined;
  committedSeq: number;
  historyVersion?: number | undefined;
  lastProgressAtMs?: number;
  previousVersion?: number | undefined;
  turnId: string;
  sliceId: number;
  startedAtMs?: number | undefined;
  state: TurnStatus;
  surface?: AgentTurnSurface | undefined;
  resumeReason?: TurnPauseReason | undefined;
  publishExternally?: boolean | undefined;
  turnStartSeq?: number | undefined;
  source: Source;
  errorMessage?: string | undefined;
  resumedFromSliceId?: number | undefined;
  traceContext?: TraceContext | undefined;
  cumulativeToolCallCount?: number | undefined;
  turnLimitWrappedUp?: boolean | undefined;
  promptSaved?: boolean | undefined;
  lostWorkerResumeCount?: number | undefined;
}): StoredTurnRecord {
  const nowMs = Date.now();
  return {
    schemaVersion: TURN_CURSOR_SCHEMA_VERSION,
    version: (args.previousVersion ?? 0) + 1,
    conversationId: args.conversationId,
    turnId: args.turnId,
    sliceId: args.sliceId,
    state: args.state,
    startedAtMs: args.startedAtMs ?? nowMs,
    lastProgressAtMs: args.lastProgressAtMs ?? nowMs,
    updatedAtMs: nowMs,
    committedSeq: args.committedSeq,
    source: args.source,
    ...definedProps({
      actor: args.actor,
      actorIdentityId: args.actorIdentityId,
      credentialSubject: args.credentialSubject,
      watch: args.watch,
      cumulativeToolCallCount: args.cumulativeToolCallCount,
      turnLimitWrappedUp: args.turnLimitWrappedUp,
      promptSaved: args.promptSaved,
      lostWorkerResumeCount: args.lostWorkerResumeCount,
      dispatchId: args.dispatchId,
      dispatchOutcome: args.dispatchOutcome,
      errorMessage: args.errorMessage,
      historyVersion: args.historyVersion,
      resumeReason: args.resumeReason,
      publishExternally: args.publishExternally,
      turnStartSeq: args.turnStartSeq,
      resultMessageId: args.resultMessageId,
      resumedFromSliceId: args.resumedFromSliceId,
      surface: args.surface,
      traceContext: args.traceContext,
    }),
  };
}

async function setStoredRecord(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    actor?: Actor | undefined;
    conversationStore?: ConversationStore | undefined;
    destination?: Destination | undefined;
    /** Confirmed destination visibility; omit when unavailable. */
    destinationVisibility?: ConversationPrivacy | undefined;
    piMessages: PiMessage[];
    piMessageProvenance: ConversationMessageProvenance[];
    piMessageSeqs: number[];
    record: StoredTurnRecord;
    /** Channel + execution metrics written beside the Redis resume cursor. */
    runtimeMetrics: {
      channelName?: string | undefined;
      cumulativeDurationMs: number;
      cumulativeUsage?: AgentTurnUsage | undefined;
    };
    source?: Source | undefined;
    /** Per-record TTL (state-split). */
    ttlMs: number;
    /** Recovery index TTL override; defaults to the resume window. */
    indexTtlMs?: number;
    fence: () => Promise<void>;
  },
): Promise<TurnRecord> {
  const stateAdapter = app.state;
  await stateAdapter.connect();

  const storedRecord = storedTurnRecordSchema.parse(args.record);
  await args.fence();
  await recordConversationActivityMetadata(app, {
    actor: args.actor,
    actorIdentityId: storedRecord.actorIdentityId,
    conversationStore: args.conversationStore,
    destination: args.destination,
    destinationVisibility: args.destinationVisibility,
    nowMs: Date.now(),
    source: args.source,
    summary: {
      ...projectTurnSummary(storedRecord),
      startedAtMs: storedRecord.startedAtMs,
      ...args.runtimeMetrics,
    },
  });
  await args.fence();
  await stateAdapter.set(
    turnCursorKey(storedRecord.conversationId, storedRecord.turnId),
    storedRecord,
    args.ttlMs,
  );
  // The per-conversation recovery index contains many turns; keep the resume
  // window so a terminal write cannot expire unfinished siblings.
  await args.fence();
  await appendTurnSummary(
    app,
    projectTurnSummary(storedRecord),
    turnCursorIndexTtlMs(args.indexTtlMs),
  );
  return materializeTurnRecord(
    storedRecord,
    {
      messages: [...args.piMessages],
      provenance: [...args.piMessageProvenance],
      seqs: [...args.piMessageSeqs],
    },
    args.runtimeMetrics,
  );
}

/**
 * Transition an unfinished turn only if the caller still holds the
 * version it loaded, preventing stale resume callbacks from winning.
 */
async function updateTurnState(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    existing: TurnRecord;
    errorMessage?: string | undefined;
    fence: () => Promise<void>;
    resultMessageId?: string | undefined;
    state: "abandoned" | "completed" | "failed";
  },
): Promise<TurnRecord | undefined> {
  // A finished Turn cannot resume. The parent span shows which path
  // finished it, and the error message says why.
  return await withSpan(
    "turn.state.finish",
    "turn.state.finish",
    {},
    async (setSpanAttributes) => {
      const updated = await writeTurnState(app, args);
      setSpanAttributes({ "app.turn.state.written": updated !== undefined });
      return updated;
    },
    {
      "app.turn.state": args.state,
      "app.turn.previous_state": args.existing.state,
      "app.turn.resume_reason": args.existing.resumeReason,
      "app.turn.slice_id": args.existing.sliceId,
      "app.turn.error_message": args.errorMessage,
    },
  );
}

async function writeTurnState(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: Parameters<typeof updateTurnState>[1],
): Promise<TurnRecord | undefined> {
  const parsed = await getStoredTurnRecord(
    app,
    args.existing.conversationId,
    args.existing.turnId,
  );
  if (!parsed || parsed.version !== args.existing.version) {
    return undefined;
  }

  return await setStoredRecord(app, {
    actor: args.existing.actor,
    fence: args.fence,
    piMessages: args.existing.piMessages,
    piMessageProvenance: args.existing.piMessageProvenance,
    piMessageSeqs: args.existing.piMessageSeqs,
    ttlMs: turnCursorTtlMs(args.state),
    runtimeMetrics: {
      cumulativeDurationMs: args.existing.cumulativeDurationMs,
      ...definedProps({
        channelName: args.existing.channelName,
        cumulativeUsage: args.existing.cumulativeUsage,
      }),
    },
    record: buildStoredRecord({
      actor: args.existing.actor,
      conversationId: args.existing.conversationId,
      turnId: args.existing.turnId,
      sliceId: args.existing.sliceId,
      state: args.state,
      committedSeq: parsed.committedSeq,
      startedAtMs: parsed.startedAtMs,
      lastProgressAtMs: parsed.lastProgressAtMs,
      previousVersion: parsed.version,
      source: args.existing.source,
      ...definedProps({
        actorIdentityId: args.existing.actorIdentityId,
        credentialSubject: args.existing.credentialSubject,
        watch: args.existing.watch,
        cumulativeToolCallCount: args.existing.cumulativeToolCallCount,
        turnLimitWrappedUp: args.existing.turnLimitWrappedUp,
        promptSaved: args.existing.promptSaved,
        lostWorkerResumeCount: args.existing.lostWorkerResumeCount,
        dispatchId: args.existing.dispatchId,
        dispatchOutcome: args.existing.dispatchOutcome,
        errorMessage: args.errorMessage ?? args.existing.errorMessage,
        historyVersion: parsed.historyVersion,
        resumeReason: args.existing.resumeReason,
        publishExternally: parsed.publishExternally,
        turnStartSeq: parsed.turnStartSeq,
        resultMessageId: args.resultMessageId ?? args.existing.resultMessageId,
        resumedFromSliceId: args.existing.resumedFromSliceId,
        surface: args.existing.surface,
        traceContext: args.existing.traceContext,
      }),
    }),
  });
}

/**
 * Commit stable Pi state and advance the turn cursor. A running or paused
 * write to a completed, failed, or abandoned Turn throws
 * `TurnAlreadyFinishedError`.
 */
export async function upsertTurnRecord(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    channelName?: string | undefined;
    conversationId: string;
    credentialSubject?: CredentialSubject | undefined;
    watch?: TurnWatch | undefined;
    cumulativeDurationMs?: number | undefined;
    cumulativeToolCallCount?: number | undefined;
    cumulativeUsage?: AgentTurnUsage | undefined;
    turnLimitWrappedUp?: boolean | undefined;
    promptSaved?: boolean | undefined;
    lostWorkerResumeCount?: number | undefined;
    destination?: Destination | undefined;
    dispatchId?: string | undefined;
    dispatchOutcome?: AgentDispatchOutcome | undefined;
    resultMessageId?: string | undefined;
    /** Confirmed destination visibility; omit when unavailable. */
    destinationVisibility?: ConversationPrivacy | undefined;
    source: Source;
    lastProgressAtMs?: number;
    conversationStore?: ConversationStore;
    turnId: string;
    sliceId: number;
    state: TurnStatus;
    surface?: AgentTurnSurface | undefined;
    piMessages: PiMessage[];
    /** Projection from the record read before this write; see `TurnRecord`. */
    storedProjection?: StoredProjection | undefined;
    /** Provenance for trailing newly committed messages, such as steering. */
    trailingMessageProvenance?: ConversationMessageProvenance[] | undefined;
    actor?: Actor | undefined;
    resumeReason?: TurnPauseReason;
    errorMessage?: string | undefined;
    resumedFromSliceId?: number | undefined;
    traceContext?: TraceContext | undefined;
    turnContexts?: PluginTurnContext[] | undefined;
    ttlMs?: number;
  },
): Promise<TurnRecord> {
  return await withTurnCursorMutation(
    app,
    args.conversationId,
    args.turnId,
    async (fence) => await upsertTurnRecordLocked(app, args, fence),
  );
}

async function upsertTurnRecordLocked(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: Parameters<typeof upsertTurnRecord>[1],
  fence: () => Promise<void>,
): Promise<TurnRecord> {
  const existingRecord = await getStoredTurnRecord(
    app,
    args.conversationId,
    args.turnId,
  );
  // A late worker that lost its lease must not restart a finished Turn or
  // commit more history to it.
  if (
    existingRecord &&
    isFinishedTurnState(existingRecord.state) &&
    !isFinishedTurnState(args.state)
  ) {
    throw new TurnAlreadyFinishedError(args.turnId, existingRecord.state);
  }
  const conversationStore = args.conversationStore ?? app.stores.conversations;
  const conversation = await conversationStore.get({
    conversationId: args.conversationId,
  });
  const executionMetrics = await executionMetricsForTurn(
    conversationStore,
    conversation,
    args.turnId,
  );
  const existingDispatchId =
    existingRecord?.dispatchId ??
    (await listTurnSummaries(app, args.conversationId)).find(
      (summary) => summary.turnId === args.turnId,
    )?.dispatchId;
  if (
    existingDispatchId &&
    args.dispatchId &&
    existingDispatchId !== args.dispatchId
  ) {
    throw new Error(`Turn ${args.turnId} dispatchId cannot be changed`);
  }
  const ttlMs = turnCursorTtlMs(args.state, args.ttlMs);
  // Attribute new user input to the turn's actor as an instruction; the event
  // store reuses committed provenance for the unchanged prefix and defaults the
  // rest to context. Platform-neutral so local identities are preserved too.
  // The Turn keeps the starting Actor. New instruction provenance can still
  // record other Actors that steer the same Turn.
  const instructionActor = args.actor;
  const commit = await commitMessages(app, {
    conversationId: args.conversationId,
    messages: args.piMessages,
    ...(instructionActor
      ? { newMessageProvenance: instructionProvenanceFor(instructionActor) }
      : undefined),
    ...(args.trailingMessageProvenance
      ? { trailingMessageProvenance: args.trailingMessageProvenance }
      : undefined),
    ...(args.storedProjection
      ? { storedProjection: args.storedProjection }
      : undefined),
    ...(args.turnContexts && args.turnContexts.length > 0
      ? {
          turnContext: {
            contexts: args.turnContexts,
            turnId: args.turnId,
          },
        }
      : undefined),
  });

  // TODO(dcramer): Remove the stored publishExternally field after no deployed
  // Turn cursor reader requires it. Current workers ignore the field.
  const turnSource = args.source ?? existingRecord?.source;
  const dispatchId = args.dispatchId ?? existingRecord?.dispatchId;
  const hasProviderLocation =
    Boolean(conversation?.location) || args.destination?.platform === "slack";
  const publishExternally =
    dispatchId || turnSource
      ? hasProviderLocation &&
        (Boolean(dispatchId) ||
          turnSource?.kind === "slack" ||
          turnSource?.kind === "event")
      : (existingRecord?.publishExternally ?? false);
  const promptSaved =
    args.promptSaved === true ||
    (existingRecord !== undefined && storedPromptSaved(existingRecord));
  // TODO(dcramer): Remove the stored turnStartSeq field one release after
  // Turn membership moved to the `turn_started` seq. A deployed worker reads
  // it as the seq before the Turn's first message, and sends the prompt
  // again without it, so write it once the prompt is saved.
  const turnStartSeq = promptSaved
    ? (await loadTurnStart(app, args.conversationId, args.turnId))?.seq
    : undefined;

  const turnActor = existingRecord?.actor ?? args.actor;
  // The Turn keeps the Identity of its starting Actor. An event Turn runs as
  // the system Actor, so it gets the system Identity, not the event author.
  const actorIdentityId =
    existingRecord?.actorIdentityId ??
    (turnActor
      ? await resolveActorIdentityId(app, app.sql, turnActor)
      : undefined);

  return await setStoredRecord(app, {
    actor: turnActor,
    fence,
    conversationStore: args.conversationStore,
    destination: args.destination,
    destinationVisibility: args.destinationVisibility,
    source: args.source,
    piMessages: commit.messages,
    piMessageProvenance: commit.provenance,
    piMessageSeqs: commit.messageSeqs,
    ttlMs,
    // Checkpoint commit also updates conversation execution metrics in SQL.
    // Channel/duration/usage are not Redis resume-cursor fields.
    runtimeMetrics: {
      channelName: args.channelName ?? conversation?.channelName,
      cumulativeDurationMs:
        args.cumulativeDurationMs ?? executionMetrics?.durationMs ?? 0,
      cumulativeUsage: args.cumulativeUsage ?? executionMetrics?.usage,
    },
    // Pass through only an explicit override so indexes stay on the resume window
    // by default even when the record takes a short terminal TTL.
    ...definedProps({ indexTtlMs: args.ttlMs }),
    record: buildStoredRecord({
      actor: turnActor,
      conversationId: args.conversationId,
      turnId: args.turnId,
      sliceId: args.sliceId,
      state: args.state,
      committedSeq: commit.committedSeq,
      historyVersion: commit.historyVersion,
      previousVersion: existingRecord?.version,
      source: args.source,
      ...definedProps({
        actorIdentityId,
        credentialSubject:
          existingRecord?.credentialSubject ?? args.credentialSubject,
        watch: existingRecord?.watch ?? args.watch,
        cumulativeToolCallCount:
          args.cumulativeToolCallCount ??
          existingRecord?.cumulativeToolCallCount,
        turnLimitWrappedUp:
          args.turnLimitWrappedUp ?? existingRecord?.turnLimitWrappedUp,
        promptSaved: promptSaved || undefined,
        lostWorkerResumeCount:
          args.lostWorkerResumeCount ?? existingRecord?.lostWorkerResumeCount,
        dispatchId,
        dispatchOutcome:
          args.dispatchOutcome ?? existingRecord?.dispatchOutcome,
        errorMessage: args.errorMessage,
        lastProgressAtMs: args.lastProgressAtMs,
        resumeReason: args.resumeReason,
        publishExternally,
        turnStartSeq,
        resultMessageId:
          args.resultMessageId ?? existingRecord?.resultMessageId,
        resumedFromSliceId: args.resumedFromSliceId,
        startedAtMs: existingRecord?.startedAtMs,
        surface: args.surface ?? existingRecord?.surface,
        traceContext: args.traceContext ?? existingRecord?.traceContext,
      }),
    }),
  });
}

type TurnSummaryWrite = {
  channelName?: string | undefined;
  conversationId: string;
  cumulativeDurationMs?: number | undefined;
  cumulativeUsage?: AgentTurnUsage | undefined;
  destination?: Destination | undefined;
  dispatchId?: string | undefined;
  dispatchOutcome?: AgentDispatchOutcome;
  resultMessageId?: string;
  destinationVisibility?: ConversationPrivacy | undefined;
  source?: Source | undefined;
  lastProgressAtMs?: number;
  conversationStore?: ConversationStore;
  actor?: Actor | undefined;
  resumeReason?: TurnPauseReason;
  turnId: string;
  sliceId: number;
  startedAtMs?: number;
  state: TurnStatus;
  surface?: AgentTurnSurface | undefined;
  traceId?: string | undefined;
  ttlMs?: number;
};

/** Record turn metadata without storing conversation messages. */
export async function recordTurnSummary(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: TurnSummaryWrite,
): Promise<void> {
  await withTurnCursorMutation(
    app,
    args.conversationId,
    args.turnId,
    async (fence) => await recordTurnSummaryOwned(app, args, fence),
  );
}

async function recordTurnSummaryOwned(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: TurnSummaryWrite,
  fence: () => Promise<void>,
): Promise<void> {
  const stored = await getStoredTurnRecord(
    app,
    args.conversationId,
    args.turnId,
  );
  const conversationStore = args.conversationStore ?? app.stores.conversations;
  const conversation = await conversationStore.get({
    conversationId: args.conversationId,
  });
  const executionMetrics = await executionMetricsForTurn(
    conversationStore,
    conversation,
    args.turnId,
  );
  const priorSummary = (await listTurnSummaries(app, args.conversationId)).find(
    (summary) => summary.turnId === args.turnId,
  );
  const finishedSummary =
    priorSummary && isFinishedTurnState(priorSummary.state)
      ? priorSummary
      : undefined;
  const finishedRecord =
    stored && isFinishedTurnState(stored.state) ? stored : undefined;
  const existing = finishedSummary ?? finishedRecord ?? stored ?? priorSummary;
  if ((finishedSummary || finishedRecord) && !isFinishedTurnState(args.state)) {
    return;
  }
  const existingDispatchId = existing?.dispatchId;
  const existingDispatchOutcome =
    priorSummary?.dispatchOutcome ?? stored?.dispatchOutcome;
  const existingResultMessageId =
    priorSummary?.resultMessageId ?? stored?.resultMessageId;
  if (
    existingDispatchId &&
    args.dispatchId &&
    existingDispatchId !== args.dispatchId
  ) {
    throw new Error(`Turn ${args.turnId} dispatchId cannot be changed`);
  }
  const nowMs = Date.now();
  // Summary-only path writes the recovery index, not the per-turn cursor key.
  const ttlMs = turnCursorIndexTtlMs(args.ttlMs);
  const summary: TurnSummary = {
    schemaVersion: TURN_CURSOR_SCHEMA_VERSION,
    version: existing?.version ?? 0,
    conversationId: args.conversationId,
    turnId: args.turnId,
    sliceId: args.sliceId,
    state: args.state,
    updatedAtMs: nowMs,
    ...definedProps({
      dispatchId: args.dispatchId ?? existingDispatchId,
      dispatchOutcome: args.dispatchOutcome ?? existingDispatchOutcome,
      resumeReason: args.resumeReason,
      resultMessageId: args.resultMessageId ?? existingResultMessageId,
      surface: args.surface ?? existing?.surface,
    }),
  };
  // As on a checkpoint, the Turn keeps the Identity of its starting Actor.
  const actorIdentityId =
    stored?.actorIdentityId ??
    (args.actor
      ? await resolveActorIdentityId(app, app.sql, args.actor)
      : undefined);
  await fence();
  await recordConversationActivityMetadata(app, {
    actor: args.actor,
    actorIdentityId,
    conversationStore,
    destination: args.destination,
    destinationVisibility: args.destinationVisibility,
    nowMs,
    source: args.source,
    summary: {
      ...summary,
      channelName: args.channelName ?? conversation?.channelName,
      cumulativeDurationMs:
        args.cumulativeDurationMs ?? executionMetrics?.durationMs ?? 0,
      cumulativeUsage: args.cumulativeUsage ?? executionMetrics?.usage,
      startedAtMs: stored?.startedAtMs ?? args.startedAtMs ?? nowMs,
    },
  });
  await fence();
  await appendTurnSummary(app, summary, ttlMs);
}

async function readTurnSummaries(
  app: Pick<AppContext, "state">,
  key: string,
): Promise<TurnSummary[]> {
  const stateAdapter = app.state;
  await stateAdapter.connect();
  const values = await stateAdapter.getList(key);
  const summaries = new Map<string, TurnSummary>();

  for (const value of [...values].reverse()) {
    let summary: TurnSummary;
    try {
      summary = parseTurnSummary(value);
    } catch {
      continue;
    }
    const summaryKey = `${summary.conversationId}:${summary.turnId}`;
    if (!summaries.has(summaryKey)) {
      summaries.set(summaryKey, summary);
    }
  }

  return [...summaries.values()].sort(
    (left, right) => right.updatedAtMs - left.updatedAtMs,
  );
}

/** List retained turn recovery projections for one conversation. */
export async function listTurnSummaries(
  app: Pick<AppContext, "state">,
  conversationId: string,
): Promise<TurnSummary[]> {
  return readTurnSummaries(app, turnCursorIndexKey(conversationId));
}

/**
 * Mark an unfinished turn cursor as abandoned when a newer turn wins. With
 * `onlyIfAuthPaused`, abandon only a Turn that still waits for sign-in. This
 * leaves a resumed Turn alone only after the worker's first running
 * checkpoint. Before that the Turn still reads as paused, so the stop abandons
 * it and signals the worker.
 */
export async function abandonTurnRecord(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    turnId: string;
    errorMessage?: string;
    onlyIfAuthPaused?: boolean;
  },
): Promise<TurnRecord | undefined> {
  return await withTurnCursorMutation(
    app,
    args.conversationId,
    args.turnId,
    async (fence) => {
      const existing = await getTurnRecord(
        app,
        args.conversationId,
        args.turnId,
      );
      if (
        !existing ||
        existing.state === "completed" ||
        existing.state === "failed" ||
        existing.state === "abandoned" ||
        (args.onlyIfAuthPaused &&
          (existing.state !== "paused" || existing.resumeReason !== "auth"))
      ) {
        return undefined;
      }

      return await updateTurnState(app, {
        existing,
        fence,
        state: "abandoned",
        errorMessage: args.errorMessage ?? existing.errorMessage,
      });
    },
  );
}

/** Mark an unfinished turn cursor as completed after delivery was accepted. */
export async function completeTurnRecord(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    expectedVersion: number;
    resultMessageId?: string | undefined;
    turnId: string;
  },
): Promise<TurnRecord | undefined> {
  return await withTurnCursorMutation(
    app,
    args.conversationId,
    args.turnId,
    async (fence) => {
      const existing = await getTurnRecord(
        app,
        args.conversationId,
        args.turnId,
      );
      if (
        !existing ||
        existing.state === "completed" ||
        existing.state === "failed" ||
        existing.state === "abandoned" ||
        existing.version !== args.expectedVersion
      ) {
        return undefined;
      }

      return await updateTurnState(app, {
        existing,
        fence,
        resultMessageId: args.resultMessageId,
        state: "completed",
      });
    },
  );
}

/** Mark an unfinished turn cursor as failed so it cannot resume. */
export async function failTurnRecord(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    expectedVersion: number;
    turnId: string;
    errorMessage?: string;
  },
): Promise<TurnRecord | undefined> {
  return await withTurnCursorMutation(
    app,
    args.conversationId,
    args.turnId,
    async (fence) => {
      const existing = await getTurnRecord(
        app,
        args.conversationId,
        args.turnId,
      );
      if (
        !existing ||
        existing.state === "completed" ||
        existing.state === "failed" ||
        existing.state === "abandoned" ||
        existing.version !== args.expectedVersion
      ) {
        return undefined;
      }

      return await updateTurnState(app, {
        existing,
        fence,
        state: "failed",
        errorMessage: args.errorMessage ?? existing.errorMessage,
      });
    },
  );
}
