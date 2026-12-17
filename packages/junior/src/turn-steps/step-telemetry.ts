import type { Source } from "@sentry/junior-plugin-api";
import * as Sentry from "@/chat/sentry";
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import { actorLogContext } from "@/chat/credentials/context";
import { eq } from "drizzle-orm";
import {
  getCurrentThreadPrivacy,
  resolveThreadPrivacy,
  runWithThreadPrivacy,
  toGenAiPayloadMetadata,
  toGenAiPayloadTraceAttributes,
} from "@/chat/thread-privacy";
import {
  logException,
  logWarn,
  serializeGenAiAttribute,
  setSpanAttributes,
  withLogContext,
  withSpan,
  type LogContext,
} from "@/chat/logging";
import { logContextToAttributes } from "@/chat/log-context";
import { GEN_AI_PROVIDER_NAME } from "@/chat/pi/client";
import { PluginCredentialFailureError } from "@/chat/services/plugin-auth-orchestration";
import {
  getToolErrorAttributes,
  isExpectedToolFailure,
  toolErrorSpanAttributes,
} from "@/chat/tool-support/tool-error-handler";
import { toolResultModelChars } from "@/chat/tool-support/result-cap";
import type { EngineContext } from "@/core/engine-context";
import type { SpanAttributes } from "@/core/telemetry";
import type { ToolExecutionHooks } from "@/core/tool";
import type {
  AdvanceTurnOptions,
  StepSection,
  WakeOutcome,
} from "@/core/turn/advance";
import { isStopCancelled } from "@/core/turn/cancel";
import type { FailureReport } from "@/core/turn/failure";
import type { StepFacts } from "@/core/turn/step";
import { resolveRootVisibility } from "@/threads/sql/privacy";
import { isTopLevel } from "@/threads/kind-behavior";
import { juniorThreads, juniorTurnInbox } from "@/db/schema";
import { turnTriggerLogContext } from "@/chat/task-execution/turn-telemetry";
import { compat__turnFailureLabels } from "./compat__turn-failure";
import { inputSource } from "./input-source";
import { modelFailureAttributes } from "./model-telemetry";
import { findTurnRequester, type TurnRequester } from "./requester";
import { runMessageAttributes } from "./run-diagnostics";
import { wakeAgentRuns } from "./agent-run-span";
import { logTurnStarted } from "./turn-logs";

const SECTION_SPANS: Record<StepSection, string> = {
  prompt_assembly: "agent.step.prepare",
};

const WORKER_OUTCOMES: Record<WakeOutcome, string> = {
  idle: "no_work",
  ended: "completed",
  failed: "failed",
  waiting: "waiting",
  yielded: "yielded",
  lease_lost: "lost_lease",
};

export async function recordWakeOutcome(
  deps: Pick<EngineContext, "executor">,
  outcome: WakeOutcome,
  turnId: string | undefined,
): Promise<string> {
  const stopped =
    outcome === "lease_lost" &&
    turnId !== undefined &&
    (await isStopCancelled(deps, turnId).catch(() => false));
  const workerOutcome = stopped ? "stopped" : WORKER_OUTCOMES[outcome];
  setSpanAttributes({ "app.worker.outcome": workerOutcome });
  return workerOutcome;
}

export function inThreadLogContext<
  M extends { threadId: string },
  A extends unknown[],
>(
  handler: (message: M, ...args: A) => Promise<void>,
): (message: M, ...args: A) => Promise<void> {
  return (message, ...args) =>
    withLogContext({ threadId: message.threadId, turnEngine: "core" }, () => {
      Sentry.getCurrentScope().setConversationId(message.threadId);
      return handler(message, ...args);
    });
}

export function requesterLogContext(
  found: TurnRequester | undefined,
): LogContext {
  const source = found?.requester.source;
  const kind = source?.kind;
  return {
    platform:
      kind === "slack" || kind === "web" || kind === "local" ? kind : undefined,
    ...slackThreadLogContext(source),
    ...(found
      ? actorLogContext(found.requester.payload.actor, found.credentialContext)
      : undefined),
  };
}

function slackThreadLogContext(source: Source | undefined): LogContext {
  if (source?.kind !== "slack") {
    return {};
  }
  const threadTs = source.threadTs ?? source.messageTs;
  return {
    destinationName: source.channelId,
    ...(threadTs
      ? { messageThreadId: `slack:${source.channelId}:${threadTs}` }
      : undefined),
  };
}

export async function findRootThreadId(
  executor: EngineContext["executor"],
  threadId: string,
): Promise<string | undefined> {
  const [row] = await executor
    .db()
    .select({
      rootThreadId: juniorThreads.rootThreadId,
      parentThreadId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return (
    row?.rootThreadId ??
    (!row || isTopLevel({ parentThreadId: row.parentThreadId ?? undefined })
      ? threadId
      : undefined)
  );
}

export async function findTurnEventTypes(
  executor: EngineContext["executor"],
  turnId: string,
): Promise<string[]> {
  const rows = await executor
    .db()
    .select({ source: juniorTurnInbox.source })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId));
  return rows.flatMap((row) => {
    const source = inputSource(row.source);
    return source.kind === "event" ? [source.eventType] : [];
  });
}

const FAILED_RUN_REPORTS = new Set<FailureReport["kind"]>([
  "attempts_exhausted",
  "host_failed",
  "model_failed",
]);

export function stepTelemetry(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<AppContext, "config" | "sql">;
  },
  bot: Pick<BotConfig, "name" | "modelId" | "reasoningLevel">,
): Required<
  Pick<
    AdvanceTurnOptions,
    "withStepContext" | "traceSection" | "captureFailure" | "reportStep"
  >
> & { endAgentRun: ReturnType<typeof wakeAgentRuns>["end"] } {
  const agentRuns = wakeAgentRuns(bot.name);
  return {
    withStepContext: async (turn, run) => {
      const [found, root, visibility, eventTypes] = await Promise.all([
        findTurnRequester(deps, turn).catch(() => undefined),
        findRootThreadId(deps.executor, turn.threadId).catch(() => undefined),
        resolveRootVisibility(deps.executor, turn.threadId).then(
          (resolved) => resolved.visibility,
          () => "private" as const,
        ),
        findTurnEventTypes(deps.executor, turn.turnId).catch(() => []),
      ]);
      const privacy = resolveThreadPrivacy({
        visibility:
          visibility ?? found?.requester.payload.slackChannel?.visibility,
      });
      const context: LogContext = {
        threadId: turn.threadId,
        rootThreadId: root,
        turnId: turn.turnId,
        turnEngine: "core",
        ...requesterLogContext(found),
        ...turnTriggerLogContext(found?.requester.source?.kind, eventTypes),
        assistantUserName: bot.name,
        modelId: bot.modelId,
      };
      return runWithThreadPrivacy(privacy, () =>
        agentRuns.inAgentRun(
          turn.turnId,
          () => ({
            ...logContextToAttributes(context),
            "gen_ai.operation.name": "invoke_agent",
            "gen_ai.request.reasoning.level": bot.reasoningLevel,
            "app.conversation.privacy": privacy,
            "app.turn.resumed": turn.resumed,
          }),
          () =>
            withSpan(
              "agent.step",
              "agent.step",
              context,
              () => {
                logTurnStarted(deps.app, turn, found?.requester);
                return run();
              },
              { "app.conversation.privacy": privacy },
            ),
        ),
      );
    },
    traceSection: (section, run) =>
      withSpan(SECTION_SPANS[section], SECTION_SPANS[section], {}, () => run()),
    captureFailure: (report) => {
      if (FAILED_RUN_REPORTS.has(report.kind)) {
        agentRuns.fail("internal_error");
      }
      return reportStepFailure(report, bot);
    },
    reportStep: (facts) => reportStepFacts(facts, bot),
    endAgentRun: agentRuns.end,
  };
}

export function reportStepFacts(
  facts: StepFacts,
  bot: Pick<BotConfig, "modelId" | "reasoningLevel">,
): void {
  switch (facts.kind) {
    case "tool_batch": {
      const sequential = facts.sequentialToolNames.length > 0;
      setSpanAttributes({
        "app.tool_batch.count": 1,
        "app.tool_batch.sequential_count": sequential ? 1 : 0,
        "app.tool_batch.sequential_call_count": sequential
          ? facts.callCount
          : 0,
        "app.tool_batch.sequential_tool_names": [...facts.sequentialToolNames]
          .sort()
          .join(","),
      });
      return;
    }
    case "deadline_reached":
      logWarn("agent.turn.timed_out", {
        "gen_ai.provider.name": GEN_AI_PROVIDER_NAME,
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.request.model": bot.modelId,
        "gen_ai.request.reasoning.level": bot.reasoningLevel,
        "app.ai.turn_timeout_ms": facts.budgetMs,
        "app.ai.turn_deadline_remaining_ms": facts.remainingMs,
      });
      return;
    case "model_retrying":
      logWarn("agent.turn.provider.retrying", {
        ...modelFailureAttributes(facts.failure),
        "app.ai.provider_error.retry_attempt": facts.attempt,
        "app.turn.id": facts.turnId,
      });
      return;
    default: {
      const unhandled: never = facts;
      throw new Error(`Unhandled step facts: ${JSON.stringify(unhandled)}`);
    }
  }
}

export function reportStepFailure(
  report: FailureReport,
  bot: Pick<BotConfig, "reasoningLevel">,
): string | undefined {
  switch (report.kind) {
    case "step_error":
      return logException(report.error, "conversation.work.failed", {
        "app.worker.elapsed_ms": report.elapsedMs,
      });
    case "attempts_exhausted": {
      const message = "The Turn's step failed on each try";
      logException(new Error(message), "conversation.work.retry.exhausted", {
        "app.run.id": report.turnId,
        "app.worker.retry_count": report.attempts,
      });
      return logException(
        new Error(message),
        "conversation.turn.agent_run_failed",
        {
          threadId: report.threadId,
          runId: report.turnId,
          turnId: report.turnId,
        },
      );
    }
    case "host_failed": {
      const failure = compat__turnFailureLabels(report.error.failure);
      return logException(report.error, "agent.turn.execution.failed", {
        "app.ai.execution_failure_reason": failure.failureCode,
        ...(failure.failureReason
          ? { "app.ai.failure_reason": failure.failureReason }
          : undefined),
      });
    }
    case "tool_failed": {
      const errorAttributes = toolErrorSpanAttributes(report.error);
      setSpanAttributes(errorAttributes);
      if (
        isExpectedToolFailure(report.error) ||
        report.error instanceof PluginCredentialFailureError
      ) {
        return undefined;
      }
      return logException(report.error, "agent.tool_call.failed", {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": report.toolName,
        "gen_ai.tool.call.id": report.callId,
        ...errorAttributes,
        ...getToolErrorAttributes(report.error),
      });
    }
    case "model_failed":
      return logException(report.error, "agent.turn.provider_error", {
        ...modelFailureAttributes(report.failure),
        "app.ai.failure_reason": report.failure.kind,
        "app.ai.outcome": "provider_error",
        ...runMessageAttributes(report.messages),
        "gen_ai.request.reasoning.level": bot.reasoningLevel,
      });
    default: {
      const unhandled: never = report;
      throw new Error(`Unhandled failure report: ${JSON.stringify(unhandled)}`);
    }
  }
}

export function withToolPayloadAttributes(
  hooks: ToolExecutionHooks | undefined,
): ToolExecutionHooks {
  return {
    ...hooks,
    afterCall: async (input) => {
      const { call, result, returned } = input;
      const end = hooks?.afterCall ? await hooks.afterCall(input) : { result };
      return {
        result: end.result,
        spanAttributes: {
          ...payloadAttributes("gen_ai.tool.call.arguments", call.arguments),
          ...(returned
            ? {
                ...payloadAttributes(
                  "gen_ai.tool.call.result",
                  result.details ?? { content: result.content },
                ),
                "app.tool_call.result.model_chars": toolResultModelChars(
                  end.result.content,
                ),
              }
            : undefined),
        },
      };
    },
  };
}

function payloadAttributes(
  prefix: "gen_ai.tool.call.arguments" | "gen_ai.tool.call.result",
  payload: unknown,
): SpanAttributes {
  const privacy = getCurrentThreadPrivacy() ?? "private";
  return {
    [prefix]: serializeGenAiAttribute(
      privacy === "public" ? payload : toGenAiPayloadMetadata(payload),
    ),
    ...toGenAiPayloadTraceAttributes(prefix, payload),
  };
}
