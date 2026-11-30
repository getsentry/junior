/**
 * Continue a paused turn via the conversation work queue.
 *
 * Wake-only: mailbox/lease own liveness; this just nudges the worker.
 */
import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import {
  recordTurnAuthorization,
  getTurnAuthorization,
} from "./authorized-turn";
import type { Destination } from "@sentry/junior-plugin-api";
import type { ConversationStore } from "@/chat/conversations/store";
import { getConversationStore } from "@/chat/db";
import {
  resolveTurnResumeRouting,
  type TurnResumeRouting,
} from "@/chat/services/turn-session-routing";
import { getDispatchRecord } from "@/chat/agent-dispatch/store";
import { logException } from "@/chat/logging";
import {
  failTurnRecord,
  loadTurnCheckpoint,
  recordTurnSummary,
  type TurnRecord,
} from "@/chat/task-execution/checkpoint";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { TraceContext } from "@/chat/task-execution/state";
import {
  ensureConversationWake,
  requestConversationWork,
} from "@/chat/task-execution/store";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import { isTopLevel } from "@/chat/conversations/kind-behavior";

export interface PausedTurnRequest {
  conversationId: string;
  destination: Destination;
  expectedVersion: number;
  traceContext?: TraceContext | undefined;
  turnId: string;
}

interface TurnWakeOptions {
  conversationStore?: ConversationStore | undefined;
  nowMs?: number;
  queue?: ConversationWorkQueue | undefined;
  state?: StateAdapter | undefined;
}

/** Look up and wake paused Turns without exposing queue or storage details. */
export interface PausedTurns {
  get(args: {
    conversationId: string;
    turnId: string;
  }): Promise<PausedTurnRequest | undefined>;
  wake(request: PausedTurnRequest): Promise<void>;
}

/** Build the worker input for a paused turn. */
export async function getPausedTurnRequest(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ConversationStore | undefined;
    turnId: string;
  },
): Promise<PausedTurnRequest | undefined> {
  const checkpoint = await loadTurnCheckpoint(app, {
    conversationId: args.conversationId,
    turnId: args.turnId,
  });
  const turn = checkpoint.record;
  if (
    !turn ||
    turn.state !== "paused" ||
    (turn.resumeReason !== "timeout" &&
      turn.resumeReason !== "yield" &&
      turn.resumeReason !== "retry" &&
      !(turn.resumeReason === "auth" && (await getTurnAuthorization(turn)))) ||
    (turn.resumeReason === "timeout" && turn.sliceId < 2)
  ) {
    return undefined;
  }
  let routing: TurnResumeRouting;
  try {
    routing = await resolveTurnResumeRouting(app, {
      conversationId: args.conversationId,
      conversationStore: args.conversationStore,
      dispatchId: turn.dispatchId,
    });
  } catch (error) {
    const failed = await failTurnRecord(app, {
      conversationId: args.conversationId,
      expectedVersion: turn.version,
      turnId: args.turnId,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    if (failed) {
      await recordFailedDispatchTurn(app, failed);
    }
    return undefined;
  }

  return {
    conversationId: args.conversationId,
    destination: routing.destination,
    turnId: args.turnId,
    expectedVersion: turn.version,
    traceContext: turn.traceContext,
  };
}

/**
 * Record that a resume failed a dispatch turn for good. Without this outcome,
 * the dispatch runs the turn again, so a failed write is only logged.
 */
export async function recordFailedDispatchTurn(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  turn: TurnRecord,
): Promise<void> {
  if (!turn.dispatchId) {
    return;
  }
  try {
    // The dispatch record owns the routing of a dispatch Conversation. Its
    // Conversation has no Slack session Source.
    const dispatch = await getDispatchRecord(app, turn.dispatchId);
    await recordTurnSummary(app, {
      conversationId: turn.conversationId,
      destination: dispatch?.destination,
      dispatchId: turn.dispatchId,
      dispatchOutcome: "failed",
      turnId: turn.turnId,
      sliceId: turn.sliceId,
      source: dispatch?.source,
      state: "failed",
      surface: turn.surface,
    });
  } catch (error) {
    logException(error, "agent.continue.dispatch_failure_summary.failed", {
      "app.ai.conversation_id": turn.conversationId,
      "app.ai.session_id": turn.turnId,
    });
  }
}

/** Wake the conversation worker for a paused turn. */
export async function wakePausedTurn(
  app: Pick<AppContext, "config" | "queue" | "state">,
  request: PausedTurnRequest,
  options: TurnWakeOptions = {},
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const conversation = await (
    options.conversationStore ?? getConversationStore()
  ).get({ conversationId: request.conversationId });
  await requestConversationWork({
    conversationId: request.conversationId,
    // A child keeps no Destination. Its workers read the Conversation.
    destination:
      conversation && !isTopLevel(conversation)
        ? undefined
        : request.destination,
    nowMs,
    state: options.state ?? app.state,
  });
  const queue = options.queue ?? createVercelConversationWorkQueue(app);
  await ensureConversationWake({
    conversationId: request.conversationId,
    idempotencyKey: [
      "agent-continue",
      request.conversationId,
      request.turnId,
      request.expectedVersion,
      nowMs,
    ].join(":"),
    nowMs,
    queue,
    state: options.state ?? app.state,
  });
}

/** Create paused Turn operations for one app. */
export function createPausedTurns(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  options: TurnWakeOptions = {},
): PausedTurns {
  return {
    get: (args) =>
      getPausedTurnRequest(app, {
        ...args,
        conversationStore: options.conversationStore,
      }),
    wake: (request) => wakePausedTurn(app, request, options),
  };
}

/** Record completed authorization and wake the sole execution owner. */
export async function wakeAuthorizedTurn(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: Parameters<typeof recordTurnAuthorization>[1],
  queue?: ConversationWorkQueue,
): Promise<void> {
  const request = await recordTurnAuthorization(app, args);
  if (request) await wakePausedTurn(app, request, { queue });
}
