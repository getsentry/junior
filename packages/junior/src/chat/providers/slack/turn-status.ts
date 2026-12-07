// The Slack status of core Turns. Main's Slack Turn holds one status session
// from its start to its reply. A core Turn runs as steps in separate workers,
// so each step shows the status while it runs and releases it when it ends.
// The Turn-ended consumer clears it after the replies.
import type { AppContext } from "@/app/context-types";
import { logException } from "@/chat/logging";
import { isDmChannel } from "@/chat/slack/client";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { createSlackAdapterAssistantStatusSession } from "@/chat/slack/assistant-thread/status";
import { createSlackAdapterStatusSender } from "@/chat/slack/assistant-thread/status-send";
import {
  buildReportedProgressStatus,
  latestProgressStatus,
} from "@/chat/runtime/report-progress";
import {
  EXECUTE_TOOL_NAME,
  toolInvocation,
} from "@/chat/tool-support/catalog-tool-call";
import type { EngineContext } from "@/core/engine-context";
import type { JsonObject, JsonValue, ToolCall } from "@earendil-works/pi-ai";
import { CODEMODE_TOOL_NAME, codeModeAttemptId } from "@/chat/codemode/result";
import type { PiMessage } from "@/core/model/pi-messages";
import { loadTurnAgentHistory } from "@/core/history/read";
import type { ToolResult } from "@/core/tool";
import { findTurnInputs, type TurnInputRecord } from "@/core/turn/inbox";
import { findOpenTurn, findTurn } from "@/core/turn/state";
import { inputSource } from "@/turn-steps/input-source";

type StatusApp = Pick<AppContext, "config" | "slackAdapter" | "state">;

/** The Slack thread that shows a Turn's status. */
type StatusTarget = { teamId: string; channelId: string; threadTs: string };

/** The status of one step, which the step releases when it ends. */
export type StepStatus = {
  /**
   * Shows a call's progress, and clears the status when its Turn waits.
   * Gives the call's result, which keeps its script's last progress.
   */
  afterCall(call: ToolCall, result: ToolResult): Promise<ToolResult>;
  /** Shows the progress of a call that a script ran. */
  afterScriptCall(call: ToolCall, result: ToolResult): Promise<void>;
  /** Shows a status of the step's own work, such as a compaction. */
  show(text: string): void;
  release(): Promise<void>;
};

// A script's `reportProgress` calls are in no model reply, so the `codemode`
// result keeps the last one's message, for the steps after it.
const SCRIPT_PROGRESS_FIELD = "reportedProgress";

/**
 * The thread of the Turn's newest Slack input, by main's rule: a channel
 * message's own thread, or a DM's thread. A top-level DM has no status.
 */
export function slackStatusTarget(
  inputs: readonly Pick<TurnInputRecord, "source">[],
): StatusTarget | undefined {
  for (const input of [...inputs].reverse()) {
    const source = inputSource(input.source);
    const slack = source.kind === "slack" ? source : undefined;
    if (!slack) continue;
    // Ingress gives a top-level message its own ts as the thread.
    const topLevelDm =
      isDmChannel(slack.channelId) && slack.threadTs === slack.messageTs;
    const threadTs = topLevelDm ? undefined : slack.threadTs;
    return threadTs
      ? { teamId: slack.teamId, channelId: slack.channelId, threadTs }
      : undefined;
  }
  return undefined;
}

/**
 * Shows the Turn's status for one step and refreshes it while the step
 * runs. A failure logs, as main's status writes do, and never fails the step.
 */
export async function showStepStatus(
  app: StatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  args: {
    turnId: string;
    inputs: readonly Pick<TurnInputRecord, "source">[];
    loadingMessages: string[];
  },
): Promise<StepStatus | undefined> {
  const target = slackStatusTarget(args.inputs);
  if (!target) return undefined;
  try {
    // A step goes on from the progress that an earlier step reported, as
    // main's resumed Turn does.
    const progress = stepProgressStatus(
      await loadTurnAgentHistory(engineCtx, args.turnId),
    );
    // The session binds the workspace's token, so its refreshes need no
    // installation context.
    const session = await inWorkspace(app, target, () => {
      const created = createSlackAdapterAssistantStatusSession({
        channelId: target.channelId,
        threadTs: target.threadTs,
        getSlackAdapter: () => app.slackAdapter(),
        loadingMessages: args.loadingMessages,
      });
      created.update(progress);
      return created;
    });
    // Main clears the status when its Turn pauses. The calls after one that
    // waits are skipped, and they show no progress.
    let waited = false;
    // The last progress that each `codemode` call's script reported.
    const scriptProgress = new Map<string, string>();
    const showProgress = (call: ToolCall) => {
      const { toolName, params } = toolInvocation(call.name, call.arguments);
      const status =
        toolName === "reportProgress"
          ? buildReportedProgressStatus(params)
          : undefined;
      if (status) session.update(status);
      return status;
    };
    return {
      async afterCall(call, result) {
        try {
          if (waited) return result;
          if (result.waits) {
            waited = true;
            await session.clear();
            return result;
          }
          showProgress(call);
          const progress = scriptProgress.get(call.id);
          const details = isJsonObject(result.details) ? result.details : {};
          return progress
            ? {
                ...result,
                details: { ...details, [SCRIPT_PROGRESS_FIELD]: progress },
              }
            : result;
        } catch (error) {
          logException(error, "turn.slack_status.failed");
          return result;
        }
      },
      async afterScriptCall(call, result) {
        try {
          if (waited || result.waits) return;
          const status = showProgress(call);
          if (status) {
            scriptProgress.set(codeModeAttemptId(call.id), status.text);
          }
        } catch (error) {
          logException(error, "turn.slack_status.failed");
        }
      },
      show(text) {
        if (!waited) session.update({ text });
      },
      async release() {
        try {
          await session.release();
          // A stop that ended the Turn while this step wrote cleared the
          // status first, so clear it again.
          const turn = await findTurn(engineCtx, args.turnId);
          if (turn && turn.state !== "running") {
            await clearEndedTurnStatus(app, engineCtx, turn, target);
          }
        } catch (error) {
          logException(error, "turn.slack_status.failed");
        }
      },
    };
  } catch (error) {
    logException(error, "turn.slack_status.failed");
    return undefined;
  }
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Main's resume reads the last direct `reportProgress` call. A core step
// starts from the last one that ran, direct, through `executeTool`, or from a
// script, so main's function gets only the calls that ran, each named as the
// tool that it ran. A step's own calls have not run when it starts.
function stepProgressStatus(messages: PiMessage[]) {
  const ran = new Map(
    messages.flatMap((message) =>
      message.role === "toolResult" && !message.isError
        ? [[message.toolCallId, message] as const]
        : [],
    ),
  );
  return latestProgressStatus(
    messages.map((message) =>
      message.role === "assistant"
        ? {
            ...message,
            content: message.content.flatMap((part): (typeof part)[] => {
              if (part.type !== "toolCall") return [part];
              const result = ran.get(part.id);
              if (!result) return [];
              if (part.name === CODEMODE_TOOL_NAME) {
                const details: JsonValue | undefined = result.details;
                const scripted = isJsonObject(details)
                  ? details[SCRIPT_PROGRESS_FIELD]
                  : undefined;
                return typeof scripted === "string"
                  ? [
                      {
                        ...part,
                        name: "reportProgress",
                        arguments: { message: scripted },
                      },
                    ]
                  : [part];
              }
              const { tool_name: name, arguments: args } = part.arguments;
              const catalog =
                part.name === EXECUTE_TOOL_NAME &&
                typeof name === "string" &&
                isJsonObject(args);
              return [catalog ? { ...part, name, arguments: args } : part];
            }),
          }
        : message,
    ),
  );
}

/** Clears the status of an ended Turn, after its replies. */
export async function clearTurnStatus(
  app: StatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  turn: { turnId: string; conversationId: string },
  inputs: readonly Pick<TurnInputRecord, "source">[],
): Promise<void> {
  const target = slackStatusTarget(inputs);
  if (target) await clearEndedTurnStatus(app, engineCtx, turn, target);
}

// The next Turn of the Conversation can already show the thread's status,
// and it clears the status itself when it ends, so the ended Turn leaves it.
async function clearEndedTurnStatus(
  app: StatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  turn: { turnId: string; conversationId: string },
  target: StatusTarget,
): Promise<void> {
  const next = await findOpenTurn(engineCtx, turn.conversationId);
  if (next && next.turnId !== turn.turnId) {
    const nextTarget = slackStatusTarget(
      await findTurnInputs(engineCtx, next.turnId),
    );
    if (
      nextTarget?.channelId === target.channelId &&
      nextTarget.threadTs === target.threadTs
    ) {
      return;
    }
  }
  await clearStatus(app, target);
}

async function clearStatus(
  app: StatusApp,
  target: StatusTarget,
): Promise<void> {
  try {
    await inWorkspace(app, target, () =>
      createSlackAdapterStatusSender({
        channelId: target.channelId,
        threadTs: target.threadTs,
        getSlackAdapter: () => app.slackAdapter(),
      })(""),
    );
  } catch (error) {
    logException(error, "turn.slack_status.failed");
  }
}

function inWorkspace<T>(
  app: StatusApp,
  target: StatusTarget,
  task: () => T | Promise<T>,
): Promise<T> {
  return runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId: target.teamId },
    task,
  });
}
