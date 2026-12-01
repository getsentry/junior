// The telemetry context and failure reports of a core Turn's steps, as main
// binds them for an agent run: the Conversation and its privacy, the
// platform, the people, and the bot. Core's spans and the step's logs and
// captures inherit it.
import type { BotConfig } from "@/chat/config";
import { actorLogContext } from "@/chat/credentials/context";
import { runWithConversationPrivacy } from "@/chat/conversation-privacy";
import { logException, withLogContext } from "@/chat/logging";
import type { EngineContext } from "@/core/engine-context";
import { modelFailureAttributes } from "@/core/model/failure";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import type { FailureReport } from "@/core/turn/failure";
import { conversationPrivacy } from "./prompt";
import { findTurnRequester } from "./requester";

/** The step hooks that give core's telemetry main's context and reports. */
export function stepTelemetry(
  deps: Pick<EngineContext, "executor">,
  bot: Pick<BotConfig, "userName">,
): Required<Pick<AdvanceTurnOptions, "withStepContext" | "captureFailure">> {
  return {
    withStepContext: async (turn, run) => {
      // Telemetry must not change the step's outcome. A failed lookup fails
      // the step's own lookup too, which core retries and then fails.
      const [found, privacy] = await Promise.all([
        findTurnRequester(deps, turn).catch(() => undefined),
        conversationPrivacy(deps.executor, turn.conversationId).catch(
          () => "private" as const,
        ),
      ]);
      const kind = found?.requester.source.kind;
      return runWithConversationPrivacy(privacy, () =>
        withLogContext(
          {
            conversationId: turn.conversationId,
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
          run,
        ),
      );
    },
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
