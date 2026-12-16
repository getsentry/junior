import type { AppContext } from "@/app/context-types";
import type { AgentRun } from "@/chat/agent/types";
import { parentResultActor } from "@/threads/kind-behavior";
import type {
  CompleteThreadTurnInput,
  ThreadTurnLifecycle,
  FailThreadTurnInput,
} from "@/threads/turn-lifecycle";
import { listWatches } from "@/chat/events/store";

import type { AgentRunOutcome } from "@/chat/runtime/agent-run-outcome";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import type { AgentRunResult } from "@/chat/services/turn-result";

export type SavedTurnResult =
  | {
      answer?: CompleteThreadTurnInput["answer"];
      finishedAtMs?: number;
      outcome: CompleteThreadTurnInput["outcome"];
    }
  | {
      eventId?: string;
      finishedAtMs?: number;
      failureCode: FailThreadTurnInput["failureCode"];
      failureReason?: FailThreadTurnInput["failureReason"];
      failureText?: FailThreadTurnInput["failureText"];
      outcome: "failed";
    };

type TurnExecutionOutcome =
  | Exclude<AgentRunOutcome, { status: "completed" }>
  | { status: "completed" };

export class AgentRunError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Agent Run failed", {
      cause,
    });
    this.name = "AgentRunError";
  }
}

export async function executeTurn(
  app: Pick<AppContext, "config" | "state">,
  agentRunner: AgentRunner,
  run: AgentRun,
  saveResult: (result: AgentRunResult) => Promise<SavedTurnResult>,
  lifecycle: ThreadTurnLifecycle,
): Promise<TurnExecutionOutcome> {
  let outcome: AgentRunOutcome;
  try {
    outcome = await agentRunner.run(run);
  } catch (error) {
    throw new AgentRunError(error);
  }
  if (outcome.status !== "completed") {
    return outcome;
  }

  const liveWatch =
    (await listWatches(app, { conversationId: run.conversationId })).length > 0;
  const saved = await saveResult(outcome.result);
  await finishTurn(lifecycle, run, saved, outcome.result, liveWatch);
  return { status: "completed" };
}

async function finishTurn(
  lifecycle: ThreadTurnLifecycle,
  run: AgentRun,
  saved: SavedTurnResult,
  result: AgentRunResult,
  liveWatch: boolean,
): Promise<void> {
  const common = {
    conversationId: run.conversationId,
    createdAtMs: saved.finishedAtMs ?? Date.now(),
    ...(run.actor
      ? { reportAs: parentResultActor(run.actor, run.source.kind) }
      : undefined),
    turnId: run.turnId,
  };
  if (saved.outcome === "failed") {
    await lifecycle.fail({
      ...common,
      ...(saved.eventId ? { eventId: saved.eventId } : undefined),
      failureCode: saved.failureCode,
      ...(saved.failureReason
        ? { failureReason: saved.failureReason }
        : undefined),
      ...(saved.failureText ? { failureText: saved.failureText } : undefined),
    });
  } else {
    await lifecycle.complete({
      ...common,
      ...(saved.answer ? { answer: saved.answer } : undefined),
      ...(result.lead ? { lead: result.lead } : undefined),
      ...(result.awaitingAnswer && saved.outcome !== "blocked"
        ? { awaitingAnswer: true }
        : undefined),
      ...(liveWatch ? { liveWatch: true } : undefined),
      outcome: saved.outcome,
    });
  }
}

export type ExecuteTurn = (
  run: AgentRun,
  saveResult: (result: AgentRunResult) => Promise<SavedTurnResult>,
) => Promise<TurnExecutionOutcome>;
