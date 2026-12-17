import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import {
  recordTurnAuthorization,
  getTurnAuthorization,
} from "./authorized-turn";
import type { Destination } from "@sentry/junior-plugin-api";
import type { ThreadStore } from "@/threads/store";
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
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { TraceContext } from "@/chat/task-execution/state";
import {
  ensureThreadWake,
  requestThreadWork,
} from "@/chat/task-execution/store";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
import { isTopLevel } from "@/threads/kind-behavior";

export interface PausedTurnRequest {
  threadId: string;
  destination: Destination;
  expectedVersion: number;
  traceContext?: TraceContext | undefined;
  turnId: string;
}

interface TurnWakeOptions {
  conversationStore?: ThreadStore | undefined;
  nowMs?: number;
  queue?: ThreadWorkQueue | undefined;
  state?: StateAdapter | undefined;
}

export interface PausedTurns {
  get(args: {
    threadId: string;
    turnId: string;
  }): Promise<PausedTurnRequest | undefined>;
  wake(request: PausedTurnRequest): Promise<void>;
}

export async function getPausedTurnRequest(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    threadId: string;
    conversationStore?: ThreadStore | undefined;
    turnId: string;
  },
): Promise<PausedTurnRequest | undefined> {
  const checkpoint = await loadTurnCheckpoint(app, {
    threadId: args.threadId,
    turnId: args.turnId,
  });
  const turn = checkpoint.record;
  if (
    !turn ||
    turn.state !== "paused" ||
    (turn.resumeReason !== "timeout" &&
      turn.resumeReason !== "yield" &&
      turn.resumeReason !== "retry" &&
      !(
        turn.resumeReason === "auth" && (await getTurnAuthorization(app, turn))
      )) ||
    (turn.resumeReason === "timeout" && turn.sliceId < 2)
  ) {
    return undefined;
  }
  let routing: TurnResumeRouting;
  try {
    routing = await resolveTurnResumeRouting(app, {
      threadId: args.threadId,
      conversationStore: args.conversationStore,
      dispatchId: turn.dispatchId,
    });
  } catch (error) {
    const failed = await failTurnRecord(app, {
      threadId: args.threadId,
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
    threadId: args.threadId,
    destination: routing.destination,
    turnId: args.turnId,
    expectedVersion: turn.version,
    traceContext: turn.traceContext,
  };
}

export async function recordFailedDispatchTurn(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  turn: TurnRecord,
): Promise<void> {
  if (!turn.dispatchId) {
    return;
  }
  try {
    const dispatch = await getDispatchRecord(app, turn.dispatchId);
    await recordTurnSummary(app, {
      threadId: turn.threadId,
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
      "app.ai.conversation_id": turn.threadId,
      "app.ai.session_id": turn.turnId,
    });
  }
}

export async function wakePausedTurn(
  app: Pick<AppContext, "config" | "queue" | "state" | "stores">,
  request: PausedTurnRequest,
  options: TurnWakeOptions = {},
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const thread = await (
    options.conversationStore ?? app.stores.conversations
  ).get({ threadId: request.threadId });
  await requestThreadWork(app, {
    threadId: request.threadId,
    destination:
      thread && !isTopLevel(thread) ? undefined : request.destination,
    nowMs,
    state: options.state ?? app.state,
  });
  const queue = options.queue ?? createVercelThreadWorkQueue(app);
  await ensureThreadWake(app, {
    threadId: request.threadId,
    idempotencyKey: [
      "agent-continue",
      request.threadId,
      request.turnId,
      request.expectedVersion,
      nowMs,
    ].join(":"),
    nowMs,
    queue,
    state: options.state ?? app.state,
  });
}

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

export async function wakeAuthorizedTurn(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: Parameters<typeof recordTurnAuthorization>[1],
  queue?: ThreadWorkQueue,
): Promise<void> {
  const request = await recordTurnAuthorization(app, args);
  if (request) await wakePausedTurn(app, request, { queue });
}
