/**
 * Turn checkpoint — public resume cursor for one turn.
 *
 * Part of conversation execution with mailbox + lease + worker.
 * History is SQL (`commitMessages`). This module is the only external gate
 * for turn cursor storage (`turn-cursor.ts` is internal).
 *
 * Public API:
 * - `loadTurnCheckpoint({ conversationId, turnId })`
 * - `saveTurnCheckpoint({ mode, conversationId, turnId, messages, ... })`
 * - fail / abandon / summary helpers for terminal and recovery edges
 */
import type { TurnWatch } from "@/chat/events/watch-creator";
import type { AppContext } from "@/app/context-types";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import type { Destination, Actor, Source } from "@sentry/junior-plugin-api";
import {
  getActiveTraceContext,
  logException,
  logWarn,
  withSpan,
  type SetSpanAttributes,
} from "@/chat/logging";
import type { PiMessage } from "@/core/model/pi-messages";
import type { CredentialSubject } from "@/chat/credentials/context";
import type { ConversationMessageProvenance } from "@/chat/conversations/provenance";
import {
  isContinuablePiBoundary,
  trimTrailingAssistantMessages,
} from "@/chat/pi/transcript";
import { addAgentTurnUsage, type AgentTurnUsage } from "@/core/usage";
import { persistWithRetry } from "@/chat/services/persist-retry";
import { TurnSliceLimitExceededError } from "@/chat/services/turn-limit";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import { AgentHistoryBranchError } from "@/chat/conversations/projection";
import {
  abandonTurnRecord,
  failTurnRecord,
  getTurnRecord,
  getStoredTurnFields,
  getTurnRecordForResume,
  listTurnSummaries,
  recordTurnSummary,
  TurnAlreadyFinishedError,
  upsertTurnRecord,
  type AgentDispatchOutcome,
  type StoredTurnFields,
  type TurnPauseReason,
  type TurnRecord,
  type TurnSummary,
  type AgentTurnSurface,
} from "./turn-cursor";

export type {
  AgentDispatchOutcome,
  StoredTurnFields,
  TurnRecord,
  TurnSummary,
  AgentTurnSurface,
};
export {
  abandonTurnRecord,
  failTurnRecord,
  getStoredTurnFields,
  getTurnRecord,
  listTurnSummaries,
  recordTurnSummary,
};

/** Loaded resume cursor. A resumed checkpoint always has its record. */
export type TurnCheckpoint =
  | {
      resumed: true;
      sliceId: number;
      record: TurnRecord;
    }
  | {
      resumed: false;
      sliceId: 1;
      record?: TurnRecord | undefined;
    };

/**
 * Lifecycle fields for a checkpoint write.
 * Routing/metrics/provenance are only for SQL dual-write / resume restore.
 * Profile, reasoning, concrete model id, and skills are not checkpoint fields.
 */
interface TurnCheckpointWrite {
  conversationId: string;
  turnId: string;
  messages: PiMessage[];
  /** Required for running/paused; optional for completed/failed (falls back to stored). */
  sliceId?: number | undefined;
  // --- SQL dual-write / restore only ---
  actor?: Actor | undefined;
  channelName?: string | undefined;
  credentialSubject?: CredentialSubject | undefined;
  watch?: TurnWatch | undefined;
  destination?: Destination | undefined;
  destinationVisibility?: ConversationPrivacy | undefined;
  dispatchId?: string | undefined;
  dispatchOutcome?: AgentDispatchOutcome | undefined;
  source: Source;
  surface?: AgentTurnSurface | undefined;
  /** Tool calls charged to this turn; survives history replacement. */
  cumulativeToolCallCount?: number | undefined;
  /** The turn limit already blocked one step; survives history replacement. */
  turnLimitWrappedUp?: boolean | undefined;
  /** This slice added the Turn's prompt to the saved messages. */
  promptSaved?: boolean | undefined;
  /** Times recovery resumed this turn after a lost worker; survives later writes. */
  lostWorkerResumeCount?: number | undefined;
  trailingMessageProvenance?: ConversationMessageProvenance[] | undefined;
  turnContexts?: PluginTurnContext[] | undefined;
  durationMs?: number | undefined;
  usage?: AgentTurnUsage | undefined;
  errorMessage?: string | undefined;
  resultMessageId?: string | undefined;
}

type ProgressCheckpointArgs =
  | (TurnCheckpointWrite & { mode: "running"; sliceId: number })
  | (TurnCheckpointWrite & {
      mode: "paused";
      reason: TurnPauseReason;
      sliceId: number;
      /** A pause that would start a slice past this fails the turn. */
      maxSlicesPerTurn: number;
      /**
       * The turn paused before it added its prompt, so `messages` is committed
       * history. Its tail can be the reply of an earlier turn.
       */
      beforePrompt?: boolean;
    });

type TerminalCheckpointArgs = TurnCheckpointWrite & {
  mode: "completed" | "failed";
};

type SaveTurnCheckpointArgs = ProgressCheckpointArgs | TerminalCheckpointArgs;

function definedProps<T extends Record<string, unknown>>(
  values: T,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

function addDurationMs(
  prior: number | undefined,
  current: number | undefined,
): number | undefined {
  const total = [prior, current].reduce<number | undefined>((sum, value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return sum;
    }
    return (sum ?? 0) + Math.max(0, Math.floor(value));
  }, undefined);
  return total;
}

/** Boundary safe to continue after auth/timeout (trim mid-assistant). */
export function continuableMessages(
  messages: PiMessage[],
  fallback?: PiMessage[],
): PiMessage[] {
  const current = trimTrailingAssistantMessages(messages);
  if (current.length > 0 && isContinuablePiBoundary(current)) {
    return current;
  }
  return trimTrailingAssistantMessages(fallback ?? []);
}

/** Load resume cursor for one turn. */
export async function loadTurnCheckpoint(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    turnId: string;
  },
): Promise<TurnCheckpoint> {
  const record = await getTurnRecordForResume(
    app,
    args.conversationId,
    args.turnId,
  );
  if (record?.state === "paused") {
    return { resumed: true, sliceId: record.sliceId, record };
  }
  return { resumed: false, sliceId: 1, record };
}

/**
 * Save turn progress.
 *
 * - `running` / `paused`: best-effort; returns the stored record or undefined
 * - `completed` / `failed`: retries until write accepts; throws on hard failure
 */
export function saveTurnCheckpoint(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: ProgressCheckpointArgs,
): Promise<TurnRecord | undefined>;
export function saveTurnCheckpoint(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: TerminalCheckpointArgs,
): Promise<void>;
export async function saveTurnCheckpoint(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: SaveTurnCheckpointArgs,
): Promise<TurnRecord | undefined | void> {
  // A resumed turn continues the trace from the caller's span, not from the
  // save span.
  const traceContext = getActiveTraceContext();
  // The agent loop waits for running saves after each tool step.
  return await withSpan(
    "turn.checkpoint.save",
    "turn.checkpoint.save",
    {},
    async (setSpanAttributes) => {
      if (args.mode === "running") {
        return await saveRunning(app, args, traceContext, setSpanAttributes);
      }
      if (args.mode === "paused") {
        return await savePaused(app, args, traceContext, setSpanAttributes);
      }
      await saveDone(app, args, traceContext);
      return undefined;
    },
    { "app.turn.checkpoint.mode": args.mode },
  );
}

type TraceContext = ReturnType<typeof getActiveTraceContext>;

function sharedWrite(
  args: TurnCheckpointWrite,
  traceContext: TraceContext,
  latest?: TurnRecord,
) {
  return {
    conversationId: args.conversationId,
    source: args.source,
    turnId: args.turnId,
    ...definedProps({
      actor: args.actor,
      channelName: args.channelName ?? latest?.channelName,
      credentialSubject: args.credentialSubject,
      watch: args.watch,
      destination: args.destination,
      destinationVisibility: args.destinationVisibility,
      dispatchId: args.dispatchId ?? latest?.dispatchId,
      surface: args.surface ?? latest?.surface,
      traceContext: latest?.traceContext ?? traceContext,
      cumulativeToolCallCount:
        args.cumulativeToolCallCount ?? latest?.cumulativeToolCallCount,
      turnLimitWrappedUp: args.turnLimitWrappedUp ?? latest?.turnLimitWrappedUp,
      promptSaved: args.promptSaved,
      lostWorkerResumeCount:
        args.lostWorkerResumeCount ?? latest?.lostWorkerResumeCount,
    }),
  };
}

async function saveRunning(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: Extract<SaveTurnCheckpointArgs, { mode: "running" }>,
  traceContext: TraceContext,
  setSpanAttributes: SetSpanAttributes,
): Promise<TurnRecord | undefined> {
  if (args.messages.length === 0 || !isContinuablePiBoundary(args.messages)) {
    return undefined;
  }
  try {
    const latest = await getTurnRecord(app, args.conversationId, args.turnId);
    return await upsertTurnRecord(app, {
      ...sharedWrite(args, traceContext, latest),
      ...definedProps({
        storedProjection: latest?.storedProjection,
        trailingMessageProvenance: args.trailingMessageProvenance,
        turnContexts: args.turnContexts,
      }),
      cumulativeDurationMs: latest?.cumulativeDurationMs,
      cumulativeUsage: latest?.cumulativeUsage,
      piMessages: args.messages,
      sliceId: args.sliceId,
      state: "running",
    });
  } catch (error) {
    // Quiet only branch races and late workers on best-effort running
    // checkpoints. The span keeps the reason: a resume that must save its
    // input fails on it.
    if (error instanceof TurnAlreadyFinishedError) {
      setSpanAttributes({
        "app.turn.checkpoint.rejected": error.name,
        "app.turn.previous_state": error.state,
      });
    } else if (error instanceof AgentHistoryBranchError) {
      setSpanAttributes({ "app.turn.checkpoint.rejected": error.name });
    } else {
      logException(error, "agent.turn.checkpoint.running.failed", {
        "app.ai.resume_conversation_id": args.conversationId,
        "app.ai.resume_session_id": args.turnId,
        "app.ai.resume_slice_id": args.sliceId,
      });
    }
    return undefined;
  }
}

async function savePaused(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: Extract<SaveTurnCheckpointArgs, { mode: "paused" }>,
  traceContext: TraceContext,
  setSpanAttributes: SetSpanAttributes,
): Promise<TurnRecord | undefined> {
  // Yield keeps the current slice; auth/timeout/retry advance it.
  const keepSlice = args.reason === "yield";
  const nextSliceId = keepSlice ? args.sliceId : args.sliceId + 1;
  try {
    const latest = await getTurnRecord(app, args.conversationId, args.turnId);
    // Committed history stays whole. A trimmed copy is a branch of it, and
    // the resumed turn adds its prompt after the tail.
    const keepsMessages =
      args.reason === "yield" ||
      args.beforePrompt === true ||
      continuableMessages(args.messages).length > 0;
    const messages =
      args.reason === "yield" || args.beforePrompt
        ? [...args.messages]
        : continuableMessages(args.messages, latest?.piMessages);

    if (args.reason === "auth") {
      if (
        !args.beforePrompt &&
        messages.length > 0 &&
        !isContinuablePiBoundary(messages)
      ) {
        return undefined;
      }
    } else if (messages.length === 0 || !isContinuablePiBoundary(messages)) {
      return undefined;
    }

    const base = {
      ...sharedWrite(args, traceContext, latest),
      ...definedProps({
        cumulativeDurationMs: addDurationMs(
          latest?.cumulativeDurationMs,
          args.durationMs,
        ),
        cumulativeUsage: addAgentTurnUsage(latest?.cumulativeUsage, args.usage),
        errorMessage: args.errorMessage,
      }),
      piMessages: messages,
      // The stored boundary keeps its own prompt flag. The flag in `args`
      // describes messages that this save does not store.
      ...(keepsMessages ? undefined : { promptSaved: undefined }),
      resumeReason: args.reason,
    };

    if (!keepSlice && nextSliceId > args.maxSlicesPerTurn) {
      const error = new TurnSliceLimitExceededError(args.maxSlicesPerTurn);
      await upsertTurnRecord(app, {
        ...base,
        ...definedProps({ resumedFromSliceId: latest?.resumedFromSliceId }),
        errorMessage: error.message,
        sliceId: args.sliceId,
        state: "failed",
      });
      throw error;
    }

    return await upsertTurnRecord(app, {
      ...base,
      ...definedProps({
        resumedFromSliceId: keepSlice
          ? latest?.resumedFromSliceId
          : args.sliceId,
      }),
      sliceId: nextSliceId,
      // Stored name is historical; means "paused, may continue".
      state: "paused",
    });
  } catch (error) {
    if (error instanceof TurnSliceLimitExceededError) {
      throw error;
    }
    // A late worker cannot pause a finished Turn. Callers see an unsaved pause.
    if (error instanceof TurnAlreadyFinishedError) {
      setSpanAttributes({
        "app.turn.checkpoint.rejected": error.name,
        "app.turn.previous_state": error.state,
      });
      return undefined;
    }
    logException(error, "agent.turn.checkpoint.paused.failed", {
      "app.ai.resume_conversation_id": args.conversationId,
      "app.ai.resume_session_id": args.turnId,
      "app.ai.resume_from_slice_id": args.sliceId,
      "app.ai.resume_next_slice_id": nextSliceId,
      "app.ai.resume_reason": args.reason,
    });
    return undefined;
  }
}

async function saveDone(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: Extract<SaveTurnCheckpointArgs, { mode: "completed" | "failed" }>,
  traceContext: TraceContext,
): Promise<void> {
  let latest: TurnRecord | undefined;
  await persistWithRetry(async () => {
    latest = await getTurnRecord(app, args.conversationId, args.turnId);
  });
  const sliceId = args.sliceId ?? latest?.sliceId;
  if (sliceId === undefined) {
    throw new Error(
      "Completed turn checkpoint requires a slice id from the caller or the latest stored record",
    );
  }
  await persistWithRetry(async () => {
    await upsertTurnRecord(app, {
      ...sharedWrite(args, traceContext, latest),
      ...definedProps({
        cumulativeDurationMs: addDurationMs(
          latest?.cumulativeDurationMs,
          args.durationMs,
        ),
        cumulativeUsage: addAgentTurnUsage(latest?.cumulativeUsage, args.usage),
        dispatchOutcome: args.dispatchOutcome ?? latest?.dispatchOutcome,
        errorMessage: args.errorMessage,
        resultMessageId: args.resultMessageId ?? latest?.resultMessageId,
      }),
      piMessages: args.messages,
      sliceId,
      state: args.mode,
    });
  });
}

/** Recovery resumes a turn at most once after its worker stops checking in. */
const MAX_LOST_WORKER_RESUMES = 1;
/**
 * Saved on the paused turn when recovery resumes it. The resumed run replaces
 * it at its first save.
 */
export const LOST_WORKER_RESUME_MESSAGE =
  "Turn lost its worker; resuming from its last boundary";

/** True when a resumed turn lost its worker again before it saved anything. */
export function lostWorkerBeforeFirstSave(turn: TurnRecord): boolean {
  return (
    turn.errorMessage === LOST_WORKER_RESUME_MESSAGE &&
    (turn.lostWorkerResumeCount ?? 0) >= MAX_LOST_WORKER_RESUMES
  );
}

/**
 * Pause a turn whose worker stopped checking in, so it resumes from its last
 * save. Returns false when the turn already used its resume or has no slice
 * left.
 */
export async function pauseLostWorkerTurn(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  turn: TurnRecord,
  maxSlicesPerTurn: number,
): Promise<boolean> {
  if (
    (turn.lostWorkerResumeCount ?? 0) >= MAX_LOST_WORKER_RESUMES ||
    // Past the slice limit, the save fails the turn without a reply.
    turn.sliceId + 1 > maxSlicesPerTurn
  ) {
    return false;
  }
  const paused = await saveTurnCheckpoint(app, {
    mode: "paused",
    reason: "retry",
    conversationId: turn.conversationId,
    turnId: turn.turnId,
    sliceId: turn.sliceId,
    maxSlicesPerTurn,
    messages: turn.piMessages,
    source: turn.source,
    lostWorkerResumeCount: (turn.lostWorkerResumeCount ?? 0) + 1,
    errorMessage: LOST_WORKER_RESUME_MESSAGE,
  });
  if (!paused) return false;
  logWarn("agent.turn.lost_worker.resumed", {
    "app.ai.conversation_id": turn.conversationId,
    "app.ai.session_id": turn.turnId,
    "app.ai.resume_slice_id": paused.sliceId,
  });
  return true;
}
