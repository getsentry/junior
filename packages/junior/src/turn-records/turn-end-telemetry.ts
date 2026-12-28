import { asc, eq } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { BotConfig } from "@/chat/config";
import { logContextToAttributes, type LogAttributes } from "@/chat/log-context";
import { logException } from "@/chat/logging";
import { turnTriggerLogContext } from "@/turn-records/turn-telemetry";
import type { PiMessage } from "@/core/model/pi-messages";
import * as Sentry from "@/chat/sentry";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { ReportTurnEnded, TurnEndReport } from "@/core/turn/end-report";
import { findTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnFailureLabels } from "@/threads/turn-failure-labels";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { inputSource } from "@/turn-records/input-source";
import { findTurnRequester } from "@/turn-records/requester";
import { runMessageAttributes } from "@/turn-records/run-diagnostics";
import {
  findRootThreadId,
  findTurnEventTypes,
  requesterLogContext,
} from "@/turn-records/turn-log-context";
import {
  logDeadLetteredInputs,
  logMissingAnswer,
  logTurnEnded,
} from "@/turn-records/turn-logs";
import { readTurnModelId } from "@/turn-records/turn-model";

export function turnEndTelemetry(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<BaseContext, "config" | "sql">;
  },
  bot: Pick<BotConfig, "modelId" | "reasoningLevel">,
): ReportTurnEnded {
  return async (report) => {
    const { startedAtMs, endedAtMs } = report;
    if (startedAtMs === undefined) {
      return;
    }
    const timing = {
      startedAtMs,
      endedAtMs,
      failed: report.outcome === "failed",
    };
    try {
      const base = {
        "gen_ai.conversation.id": report.threadId,
        "app.turn.id": report.turnId,
      };
      await logDeadLetteredInputs(deps, report);
      const first = await firstInput(deps, report.turnId);
      const [found, rootThreadId, eventTypes] = await Promise.all([
        findTurnRequester(deps, report),
        findRootThreadId(deps.executor, report.threadId),
        findTurnEventTypes(deps.executor, report.turnId),
      ]);
      const requester = logContextToAttributes({
        rootThreadId,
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
        "app.run.id": report.turnId,
        "gen_ai.request.model": await readTurnModelId(
          deps,
          bot,
          report.threadId,
        ),
        "gen_ai.request.reasoning.level": bot.reasoningLevel,
        ...replyCounts,
        ...(await failureMessage(deps, report, replyCounts)),
      });
    } catch (error) {
      logException(error, "turn.end_telemetry.failed", {
        "app.turn.id": report.turnId,
        "gen_ai.conversation.id": report.threadId,
      });
    }
  };
}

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

function replyAttributes(
  report: TurnEndReport,
  history: PiMessage[],
): LogAttributes {
  const failureCode = report.failureCode
    ? turnFailureLabels(report).failureCode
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
    ...(finishReasons && outcome !== "provider_error"
      ? { "gen_ai.response.finish_reasons": finishReasons }
      : undefined),
  };
}
