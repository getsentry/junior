// The telemetry context, spans and failure reports of a core Turn's steps,
// as main binds them for an agent run: the Conversation, the platform, the
// people, the bot and the Turn. Each step runs in main's agent span, so core's
// spans and the step's logs and captures nest under it and inherit its
// context.
import type { BotConfig } from "@/chat/config";
import { actorLogContext } from "@/chat/credentials/context";
import { logException, withSpan } from "@/chat/logging";
import type { EngineContext } from "@/core/engine-context";
import { modelFailureAttributes } from "@/core/model/failure";
import type { AdvanceTurnOptions, StepSection } from "@/core/turn/advance";
import type { FailureReport } from "@/core/turn/failure";
import { findTurnRequester } from "./requester";

/** Main's span for each part of a step that core names. */
const SECTION_SPANS: Record<StepSection, string> = {
  prompt_assembly: "agent.step.prepare",
};

/** The hooks that give core's step telemetry main's names and context. */
export function stepTelemetry(
  deps: Pick<EngineContext, "executor">,
  bot: Pick<BotConfig, "userName" | "modelId" | "reasoningLevel">,
): Required<
  Pick<
    AdvanceTurnOptions,
    "withStepContext" | "traceSection" | "captureFailure"
  >
> {
  return {
    withStepContext: async (turn, run) => {
      // Telemetry must not change the step's outcome. A failed lookup fails
      // the step's own lookup too, which core retries and then fails.
      const found = await findTurnRequester(deps, turn).catch(() => undefined);
      const kind = found?.requester.source.kind;
      return withSpan(
        `invoke_agent ${bot.userName}`,
        "gen_ai.invoke_agent",
        {
          conversationId: turn.conversationId,
          turnId: turn.turnId,
          platform:
            kind === "slack" || kind === "web" || kind === "local"
              ? kind
              : undefined,
          ...(found
            ? actorLogContext(
                found.requester.payload.actor,
                found.credentialContext,
              )
            : undefined),
          assistantUserName: bot.userName,
        },
        () => run(),
        {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.agent.model": bot.modelId,
          "gen_ai.agent.reasoning.level": bot.reasoningLevel,
          "gen_ai.output.type": "text",
          "app.ai.session.conversation_id": turn.conversationId,
          "app.ai.turn.session_id": turn.turnId,
        },
      );
    },
    traceSection: (section, run) =>
      withSpan(SECTION_SPANS[section], SECTION_SPANS[section], {}, () => run()),
    captureFailure: reportStepFailure,
  };
}

/**
 * Reports a failure of a core Turn's step under main's event names and
 * attributes, and gives the Sentry event id of the report that the Turn
 * stores. Without one, the Turn stores no reference.
 */
export function reportStepFailure(report: FailureReport): string | undefined {
  switch (report.kind) {
    case "step_error":
      // Model requests do not throw, so no provider retry reaches here, and
      // none is skipped as main's worker skips them.
      return logException(report.error, "conversation.work.failed", {
        "app.worker.elapsed_ms": report.elapsedMs,
      });
    case "attempts_exhausted": {
      // Sentry drops a second capture of the same error, so each has its own.
      const message = "The Turn's step failed on each try";
      logException(new Error(message), "conversation.work.retry.exhausted", {
        "app.run.id": report.turnId,
        "app.worker.retry_count": report.attempts,
      });
      // Main's keys. The Turn is the Run.
      return logException(
        new Error(message),
        "conversation.turn.agent_run_failed",
        {
          conversationId: report.conversationId,
          runId: report.turnId,
          turnId: report.turnId,
        },
      );
    }
    case "host_failed": {
      const { failure } = report.error;
      return logException(report.error, "agent.turn.execution.failed", {
        "app.ai.execution_failure_reason": failure.failureCode,
        ...(failure.failureReason
          ? { "app.ai.failure_reason": failure.failureReason }
          : undefined),
      });
    }
    case "model_failed":
      return logException(report.error, "agent.turn.provider_error", {
        ...modelFailureAttributes(report.failure),
        "app.ai.failure_reason": report.failure.kind,
      });
    default: {
      const unhandled: never = report;
      throw new Error(`Unhandled failure report: ${JSON.stringify(unhandled)}`);
    }
  }
}
