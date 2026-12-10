// The telemetry context, spans and failure reports of a core Turn's steps,
// as main binds them for an agent run: the Conversation and its privacy, the
// platform, the people, the bot and the Turn. Each step runs in main's agent
// span, so core's spans and the step's logs and captures nest under it.
import type { Source } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import { actorLogContext } from "@/chat/credentials/context";
import { eq } from "drizzle-orm";
import {
  getCurrentConversationPrivacy,
  resolveConversationPrivacy,
  runWithConversationPrivacy,
  toGenAiPayloadMetadata,
  toGenAiPayloadTraceAttributes,
} from "@/chat/conversation-privacy";
import {
  logException,
  logWarn,
  serializeGenAiAttribute,
  setSpanAttributes,
  withLogContext,
  withSpan,
  type LogContext,
} from "@/chat/logging";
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
import { resolveRootVisibility } from "@/conversations/sql/privacy";
import { isTopLevel } from "@/conversations/kind-behavior";
import { juniorConversations, juniorTurnInbox } from "@/db/schema";
import { turnTriggerLogContext } from "@/chat/task-execution/turn-telemetry";
import { compat__turnFailureLabels } from "./compat__turn-failure";
import { inputSource } from "./input-source";
import { modelFailureAttributes } from "./model-spans";
import { findTurnRequester, type TurnRequester } from "./requester";
import { runMessageAttributes } from "./run-diagnostics";
import { withStepModelCalls } from "./step-agent-span";
import { logTurnStarted } from "./turn-logs";

/** Main's span for each part of a step that core names. */
const SECTION_SPANS: Record<StepSection, string> = {
  prompt_assembly: "agent.step.prepare",
};

/** Main's `app.worker.outcome` for each wake outcome, plus `waiting`. */
const WORKER_OUTCOMES: Record<WakeOutcome, string> = {
  idle: "no_work",
  ended: "completed",
  failed: "failed",
  waiting: "waiting",
  yielded: "yielded",
  lease_lost: "lost_lease",
};

/**
 * Sets main's `app.worker.outcome` for a wake on its `queue.process`.
 * `turnId` is the wake's last claimed Turn. A stop ends the lease of a
 * running step, so a lost lease of a stopped Turn is `stopped`, and
 * `lost_lease` counts the other losses, such as a takeover.
 */
export async function recordWakeOutcome(
  deps: Pick<EngineContext, "executor">,
  outcome: WakeOutcome,
  turnId: string | undefined,
): Promise<void> {
  // Telemetry must not fail the wake, so a failed lookup keeps `lost_lease`.
  const stopped =
    outcome === "lease_lost" &&
    turnId !== undefined &&
    (await isStopCancelled(deps, turnId).catch(() => false));
  setSpanAttributes({
    "app.worker.outcome": stopped ? "stopped" : WORKER_OUTCOMES[outcome],
  });
}

/**
 * Wraps a queue handler so that core's logs outside a step carry the
 * Conversation and the engine, as main's do.
 */
export function inConversationLogContext<
  M extends { conversationId: string },
  A extends unknown[],
>(
  handler: (message: M, ...args: A) => Promise<void>,
): (message: M, ...args: A) => Promise<void> {
  return (message, ...args) =>
    withLogContext(
      { conversationId: message.conversationId, turnEngine: "core" },
      () => handler(message, ...args),
    );
}

/**
 * Main's run context of a Turn's requester: the platform, the Slack thread
 * and channel, and the people.
 */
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

// Main's `messaging.message.conversation_id` is the Slack thread's id.
function slackThreadLogContext(source: Source | undefined): LogContext {
  if (source?.kind !== "slack") {
    return {};
  }
  const threadTs = source.threadTs ?? source.messageTs;
  return {
    destinationName: source.channelId,
    ...(threadTs
      ? { messageConversationId: `slack:${source.channelId}:${threadTs}` }
      : undefined),
  };
}

/**
 * Main's `app.conversation.root_id`: the Conversation's tree root, itself
 * for a top-level Conversation with no row (chat/app/conversation-work.ts).
 */
export async function findRootConversationId(
  executor: EngineContext["executor"],
  conversationId: string,
): Promise<string | undefined> {
  const [row] = await executor
    .db()
    .select({
      rootConversationId: juniorConversations.rootConversationId,
      parentConversationId: juniorConversations.parentConversationId,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return (
    row?.rootConversationId ??
    (!row ||
    isTopLevel({ parentConversationId: row.parentConversationId ?? undefined })
      ? conversationId
      : undefined)
  );
}

/** The types of a core Turn's Event inputs, for its trigger telemetry. */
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

/** The hooks that give core's step telemetry main's names and context. */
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
> {
  return {
    withStepContext: async (turn, run) => {
      // Telemetry must not change the step's outcome. A failed lookup fails
      // the step's own lookup too, which core retries and then fails.
      const [found, root, visibility, eventTypes] = await Promise.all([
        findTurnRequester(deps, turn).catch(() => undefined),
        findRootConversationId(deps.executor, turn.conversationId).catch(
          () => undefined,
        ),
        resolveRootVisibility(deps.executor, turn.conversationId).then(
          (resolved) => resolved.visibility,
          () => "private" as const,
        ),
        findTurnEventTypes(deps.executor, turn.turnId).catch(() => []),
      ]);
      // The step saves a Slack Conversation's visibility once it reads its
      // inputs, so its first step reads the channel's from the requester,
      // as main has it before its run.
      const privacy = resolveConversationPrivacy({
        visibility:
          visibility ?? found?.requester.payload.slackChannel?.visibility,
      });
      return runWithConversationPrivacy(privacy, () =>
        withSpan(
          `invoke_agent ${bot.name}`,
          "gen_ai.invoke_agent",
          {
            conversationId: turn.conversationId,
            rootConversationId: root,
            turnId: turn.turnId,
            turnEngine: "core",
            ...requesterLogContext(found),
            ...turnTriggerLogContext(found?.requester.source?.kind, eventTypes),
            assistantUserName: bot.name,
            modelId: bot.modelId,
          },
          (set) =>
            withStepModelCalls(set, () => {
              logTurnStarted(deps.app, turn, found?.requester);
              return run();
            }),
          {
            "gen_ai.operation.name": "invoke_agent",
            "gen_ai.agent.model": bot.modelId,
            "gen_ai.agent.reasoning.level": bot.reasoningLevel,
            "gen_ai.output.type": "text",
            "app.conversation.privacy": privacy,
            "app.ai.session.conversation_id": turn.conversationId,
            "app.ai.turn.session_id": turn.turnId,
          },
        ),
      );
    },
    traceSection: (section, run) =>
      withSpan(SECTION_SPANS[section], SECTION_SPANS[section], {}, () => run()),
    captureFailure: (report) => reportStepFailure(report, bot),
    reportStep: (facts) => reportStepFacts(facts, bot),
  };
}

/**
 * Gives a step's facts main's names: a tool batch's counts on the step's
 * `gen_ai.invoke_agent`, and the `agent.turn.timed_out` and
 * `agent.turn.provider.retrying` warnings. Main totals the counts over a
 * run, and a core step has at most one batch.
 */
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

/**
 * Reports a failure of a core Turn's step under main's event names and
 * attributes, and gives the Sentry event id of the report that the Turn
 * stores. Without one, the Turn stores no reference.
 */
export function reportStepFailure(
  report: FailureReport,
  bot: Pick<BotConfig, "reasoningLevel">,
): string | undefined {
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
      const failure = compat__turnFailureLabels(report.error.failure);
      return logException(report.error, "agent.turn.execution.failed", {
        "app.ai.execution_failure_reason": failure.failureCode,
        ...(failure.failureReason
          ? { "app.ai.failure_reason": failure.failureReason }
          : undefined),
      });
    }
    case "tool_failed": {
      // As main's tool error handler: the active span is the call's
      // `execute_tool` span, and an expected failure is not reported.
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
      // Main reports its run's diagnostics with a provider error
      // (chat/services/turn-failure-response.ts).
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

/**
 * Adds main's payload attributes to each tool call's `gen_ai.execute_tool`
 * span: the arguments, and the result of a tool that returned, with the
 * size of the text that the model reads.
 */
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
          // As main: an executed tool's details, or its content without them.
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

/**
 * A payload in a public Conversation, only its metadata in a private one, and
 * the flattened `type`, `size` and `keys` in both. `withStepContext` binds the
 * privacy, and unbound means private.
 */
function payloadAttributes(
  prefix: "gen_ai.tool.call.arguments" | "gen_ai.tool.call.result",
  payload: unknown,
): SpanAttributes {
  const privacy = getCurrentConversationPrivacy() ?? "private";
  return {
    [prefix]: serializeGenAiAttribute(
      privacy === "public" ? payload : toGenAiPayloadMetadata(payload),
    ),
    ...toGenAiPayloadTraceAttributes(prefix, payload),
  };
}
