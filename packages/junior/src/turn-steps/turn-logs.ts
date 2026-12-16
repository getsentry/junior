import { and, count, eq, inArray, isNull, or } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { LogAttributes } from "@/chat/log-context";
import { logInfo, logWarn, summarizeMessageText } from "@/chat/logging";
import type { PiMessage } from "@/core/model/pi-messages";
import { readTurnAnswer } from "@/chat/turn-answer";
import { shouldEmitDevAgentTrace } from "@/chat/runtime/dev-agent-trace";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import type { TurnEndReport } from "@/core/turn/end-report";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnState } from "@/db/schema/turns";
import { inputSource } from "./input-source";
import type { SourcedTurnInput, TurnRequester } from "./requester";
import { readTurnThread } from "./turn-behavior";

const OPEN_TURN_STATES: TurnState[] = ["queued", "running", "waiting"];

export function logTurnStarted(
  app: Pick<AppContext, "config">,
  turn: Pick<ClaimedTurn, "stepSeq" | "attempts">,
  requester: SourcedTurnInput | undefined,
): void {
  if (!shouldEmitDevAgentTrace(app) || turn.stepSeq !== 0) {
    return;
  }
  if (turn.attempts !== 1 || !requester) {
    return;
  }
  const { source, payload } = requester;
  const messageTs = source.kind === "slack" ? source.messageTs : undefined;
  logInfo("agent.turn.started", {
    "app.message.id":
      payload.compat__messageId ?? messageTs ?? requester.idempotencyKey,
    ...(messageTs ? { "messaging.message.id": messageTs } : undefined),
  });
}

export async function logTurnEnded(
  app: Pick<AppContext, "config">,
  report: Pick<TurnEndReport, "outcome" | "conversationId" | "turnId">,
  load: () => Promise<{ history: PiMessage[]; counts: LogAttributes }>,
): Promise<void> {
  if (!shouldEmitDevAgentTrace(app) || report.outcome === "cancelled") {
    return;
  }
  const base = {
    "gen_ai.conversation.id": report.conversationId,
    "app.turn.id": report.turnId,
    "app.turn.engine": "core",
  };
  const { history, counts } = await load();
  logMessageGenerated(base, history, counts);
  if (report.outcome === "completed") {
    logInfo("agent.turn.completed", {
      ...base,
      "app.ai.outcome": counts["app.ai.outcome"],
      "app.ai.tool_call_count": counts["app.ai.tool_call_count"],
      "app.ai.tool_error_results": counts["app.ai.tool_error_results"],
    });
  } else {
    logWarn("agent.turn.failed", base);
  }
}

function logMessageGenerated(
  base: LogAttributes,
  history: PiMessage[],
  counts: LogAttributes,
): void {
  const outcome = counts["app.ai.outcome"];
  const answer = readTurnAnswer(history);
  if (answer) {
    logInfo("agent.message.generated", {
      ...base,
      "app.message.kind": "turn_answer",
      "app.ai.outcome": outcome,
      "app.turn.answer":
        "reply" in answer
          ? "reply"
          : "noReply" in answer
            ? "noReply"
            : "reportBlocked",
    });
    return;
  }
  const last = history.filter((message) => message.role === "assistant").at(-1);
  const text = (last?.content ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
  logInfo("agent.message.generated", {
    ...base,
    "app.message.kind": "assistant_outbound",
    "app.message.length": text.length,
    "app.message.output": summarizeMessageText(text),
    "app.ai.outcome": outcome,
    "app.ai.assistant_messages": counts["app.ai.assistant_messages"],
    ...(last?.stopReason
      ? { "gen_ai.response.finish_reasons": [last.stopReason] }
      : undefined),
  });
}

export async function logMissingAnswer(
  deps: Pick<EngineContext, "executor">,
  report: Pick<TurnEndReport, "outcome" | "conversationId" | "turnId">,
  requester: TurnRequester,
  history: () => Promise<PiMessage[]>,
): Promise<void> {
  if (report.outcome === "cancelled") {
    return;
  }
  const { behavior } = await readTurnThread(deps, report, requester.requester);
  if (!behavior.gated || behavior.promptMode === "lead") {
    return;
  }
  const messages = await history();
  const last = messages
    .filter((message) => message.role === "assistant")
    .at(-1);
  if (!readTurnAnswer(messages) && last?.stopReason !== "error") {
    logWarn("agent.turn.answer.missing", {
      "gen_ai.conversation.id": report.conversationId,
      "app.turn.id": report.turnId,
      "app.turn.engine": "core",
    });
  }
}

export async function logDeadLetteredInputs(
  { executor }: Pick<EngineContext, "executor">,
  report: Pick<TurnEndReport, "conversationId" | "turnId" | "failureCode">,
): Promise<void> {
  if (report.failureCode !== "attempts_exhausted") {
    return;
  }
  const db = executor.db();
  const [inputs, [turn], [pending]] = await Promise.all([
    db
      .select({ id: juniorTurnInbox.id, source: juniorTurnInbox.source })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.turnId, report.turnId)),
    db
      .select({ attempts: juniorTurns.attempts })
      .from(juniorTurns)
      .where(eq(juniorTurns.id, report.turnId)),
    db
      .select({ inputs: count() })
      .from(juniorTurnInbox)
      .leftJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
      .where(
        and(
          eq(juniorTurnInbox.conversationId, report.conversationId),
          isNull(juniorTurnInbox.droppedAt),
          or(
            isNull(juniorTurnInbox.turnId),
            inArray(juniorTurns.state, OPEN_TURN_STATES),
          ),
        ),
      ),
  ]);
  for (const input of inputs) {
    logWarn("conversation.work.dead_lettered", {
      "gen_ai.conversation.id": report.conversationId,
      "app.turn.id": report.turnId,
      "app.turn.engine": "core",
      "app.conversation.source": inputSource(input.source).kind,
      "app.inbound.attempt_count": turn?.attempts ?? 0,
      "app.inbound.message_id": input.id,
      "app.inbound.pending_count": pending?.inputs ?? 0,
    });
  }
}
