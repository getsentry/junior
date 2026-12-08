// The spans and logs of a core Turn's end, under main's names: one
// `chat.turn` for each Turn that ran, one `chat.reply` for each whose first
// input came from Slack, and turn-logs.ts. Main opens one `chat.turn` for
// each run or resume. A core Turn gets one, from its first claim to its end,
// so its waits count.
import { asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import { logContextToAttributes, type LogAttributes } from "@/chat/log-context";
import { logException } from "@/chat/logging";
import { turnTriggerLogContext } from "@/chat/task-execution/turn-telemetry";
import type { PiMessage } from "@/core/model/pi-messages";
import * as Sentry from "@/chat/sentry";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { ReportTurnEnded, TurnEndReport } from "@/core/turn/end-report";
import { findTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { compat__turnFailureLabels } from "./compat__turn-failure";
import { turnInputPayloadSchema } from "./input-payload";
import { inputSource } from "./input-source";
import { findTurnRequester } from "./requester";
import { runMessageAttributes } from "./run-diagnostics";
import {
  findRootConversationId,
  findTurnEventTypes,
  requesterLogContext,
} from "./step-telemetry";
import {
  logDeadLetteredInputs,
  logMissingAnswer,
  logTurnEnded,
} from "./turn-logs";

/** The report hook that gives a core Turn's end main's spans. */
export function turnEndTelemetry(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<AppContext, "config" | "sql">;
  },
  bot: Pick<BotConfig, "modelId" | "reasoningLevel">,
): ReportTurnEnded {
  return async (report) => {
    const { startedAtMs, endedAtMs } = report;
    // A Turn that never ran has no run to time.
    if (startedAtMs === undefined) {
      return;
    }
    const timing = {
      startedAtMs,
      endedAtMs,
      failed: report.outcome === "failed",
    };
    // Telemetry must not change what follows the end.
    try {
      const base = {
        "gen_ai.conversation.id": report.conversationId,
        "app.turn.id": report.turnId,
        "app.turn.engine": "core",
      };
      await logDeadLetteredInputs(deps, report);
      const first = await firstInput(deps, report.turnId);
      const [found, rootConversationId, eventTypes] = await Promise.all([
        findTurnRequester(deps, report),
        findRootConversationId(deps.executor, report.conversationId),
        findTurnEventTypes(deps.executor, report.turnId),
      ]);
      const requester = logContextToAttributes({
        rootConversationId,
        ...requesterLogContext(found),
        ...turnTriggerLogContext(found?.requester.source?.kind, eventTypes),
      });
      const deliveryLagMs = first && inputDeliveryLagMs(first);
      const waitMs = first && inputWaitMs(first, startedAtMs);
      emitTurnSpan("chat.turn", timing, {
        ...base,
        ...requester,
        "app.turn.input_count": report.inputCount,
        ...(deliveryLagMs === undefined
          ? undefined
          : { "app.turn.delivery_lag_ms": deliveryLagMs }),
        ...(waitMs === undefined ? undefined : { "app.turn.wait_ms": waitMs }),
      });
      const source = first && inputSource(first.source);
      const channelId = source?.kind === "slack" ? source.channelId : undefined;
      // Only a log or a span that needs the history loads it.
      let loaded: PiMessage[] | undefined;
      const history = async () =>
        (loaded ??= await loadTurnAgentHistory(deps, report.turnId));
      const counts = async () => replyAttributes(report, await history());
      await logMissingAnswer(deps, report, found, history);
      await logTurnEnded(deps.app, report, async () => ({
        history: await history(),
        counts: await counts(),
      }));
      if (channelId === undefined) {
        return;
      }
      const replyCounts = await counts();
      emitTurnSpan("chat.reply", timing, {
        ...base,
        ...requester,
        "messaging.destination.name": channelId,
        // The Turn is the Run.
        "app.run.id": report.turnId,
        "gen_ai.request.model": bot.modelId,
        "gen_ai.request.reasoning.level": bot.reasoningLevel,
        ...replyCounts,
        ...(await failureMessage(deps, report, replyCounts)),
      });
    } catch (error) {
      logException(error, "turn.end_telemetry.failed", {
        "app.turn.id": report.turnId,
        "gen_ai.conversation.id": report.conversationId,
      });
    }
  };
}

// Each span has its own trace, as `chat.turn` does on main, and links to the
// span that was active at the end, such as the step that ended the Turn.
function emitTurnSpan(
  name: string,
  {
    startedAtMs,
    endedAtMs,
    failed,
  }: { startedAtMs: number; endedAtMs: number; failed: boolean },
  attributes: LogAttributes,
): void {
  const active = Sentry.getActiveSpan();
  Sentry.startNewTrace(() => {
    const span = Sentry.startInactiveSpan({
      name,
      op: name,
      startTime: new Date(startedAtMs),
      attributes,
    });
    if (active) {
      span.addLink({ context: active.spanContext() });
    }
    if (failed) {
      span.setStatus({ code: 2, message: "internal_error" });
    }
    span.end(new Date(endedAtMs));
  });
}

// The Turn's oldest input.
async function firstInput(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
) {
  const [first] = await executor
    .db()
    .select({
      source: juniorTurnInbox.source,
      sentAt: juniorTurnInbox.sentAt,
      payload: juniorTurnInbox.payload,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt))
    .limit(1);
  return first;
}

// As main: from ingress to the first claim. A negative wait is clock skew.
function inputWaitMs(
  input: { payload: Record<string, unknown> },
  startedAtMs: number,
): number | undefined {
  const receivedAtMs = turnInputPayloadSchema.safeParse(input.payload).data
    ?.receivedAtMs;
  if (receivedAtMs === undefined) {
    return undefined;
  }
  const waitMs = startedAtMs - receivedAtMs;
  return waitMs >= 0 ? Math.round(waitMs) : undefined;
}

// Main's `exception.message` of a failed run that is not a provider error:
// the stored end reason, such as the message of the step's failure.
async function failureMessage(
  deps: Pick<EngineContext, "executor">,
  report: TurnEndReport,
  counts: LogAttributes,
): Promise<LogAttributes | undefined> {
  if (counts["app.ai.outcome"] !== "execution_failure") {
    return undefined;
  }
  const endReason = (await findTurn(deps, report.turnId))?.endReason;
  return endReason ? { "exception.message": endReason } : undefined;
}

// As main: from the send to ingress. A negative lag is clock skew, and a row
// from before ingress stored the received time has none.
function inputDeliveryLagMs(input: {
  sentAt: Date;
  payload: Record<string, unknown>;
}): number | undefined {
  const receivedAtMs = turnInputPayloadSchema.safeParse(input.payload).data
    ?.receivedAtMs;
  if (receivedAtMs === undefined) {
    return undefined;
  }
  const lagMs = receivedAtMs - input.sentAt.getTime();
  return lagMs >= 0 ? lagMs : undefined;
}

// Main's `app.ai.outcome` covers a run that saved a result, so a cancelled
// Turn has none. Core fails a model request as `model_execution_failed`.
function replyAttributes(
  report: TurnEndReport,
  history: PiMessage[],
): LogAttributes {
  const failureCode = report.failureCode
    ? compat__turnFailureLabels(report).failureCode
    : undefined;
  const outcome =
    report.outcome === "completed"
      ? "success"
      : report.outcome === "failed"
        ? failureCode === "model_execution_failed"
          ? "provider_error"
          : "execution_failure"
        : undefined;
  const { "gen_ai.response.finish_reasons": finishReasons, ...counts } =
    runMessageAttributes(history);
  return {
    ...(outcome ? { "app.ai.outcome": outcome } : undefined),
    ...(failureCode ? { "app.ai.failure_code": failureCode } : undefined),
    ...counts,
    // Core keeps a failed reply out of the history, so the last stored stop
    // reason is not the failed request's.
    ...(finishReasons && outcome !== "provider_error"
      ? { "gen_ai.response.finish_reasons": finishReasons }
      : undefined),
  };
}
