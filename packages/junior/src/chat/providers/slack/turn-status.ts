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
import { readThreadCodeChannel } from "@/chat/slack/code-channel/thread";
import {
  endCodeChannelTurn,
  showCodeChannelStatus,
} from "@/chat/slack/code-channel/session";

type StatusApp = Pick<AppContext, "config" | "slackAdapter" | "state">;

type StepStatusApp = StatusApp & Pick<AppContext, "plugins" | "sql">;

type StatusTarget = { teamId: string; channelId: string; threadTs: string };

export type StepStatus = {
  afterCall(call: ToolCall, result: ToolResult): Promise<ToolResult>;
  afterScriptCall(call: ToolCall, result: ToolResult): Promise<void>;
  show(text: string): void;
  release(): Promise<void>;
};

const SCRIPT_PROGRESS_FIELD = "reportedProgress";

export function slackStatusTarget(
  inputs: readonly Pick<TurnInputRecord, "source">[],
): StatusTarget | undefined {
  for (const input of [...inputs].reverse()) {
    const source = inputSource(input.source);
    const slack = source.kind === "slack" ? source : undefined;
    if (!slack) continue;
    const topLevelDm =
      isDmChannel(slack.channelId) && slack.threadTs === slack.messageTs;
    const threadTs = topLevelDm ? undefined : slack.threadTs;
    return threadTs
      ? { teamId: slack.teamId, channelId: slack.channelId, threadTs }
      : undefined;
  }
  return undefined;
}

export async function showStepStatus(
  app: StepStatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  args: {
    turnId: string;
    threadId: string;
    inputs: readonly Pick<TurnInputRecord, "source">[];
    loadingMessages: string[];
  },
): Promise<StepStatus | undefined> {
  const codeChannelStatus = await showCodeChannelStepStatus(
    app,
    engineCtx,
    args,
  );
  if (codeChannelStatus) return codeChannelStatus;
  const target = slackStatusTarget(args.inputs);
  if (!target) return undefined;
  try {
    const progress = stepProgressStatus(
      await loadTurnAgentHistory(engineCtx, args.turnId),
    );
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
    let waited = false;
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

async function showCodeChannelStepStatus(
  app: StepStatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  args: { turnId: string; threadId: string },
): Promise<StepStatus | undefined> {
  const channel = await readThreadCodeChannel(app, args.threadId);
  if (!channel) return undefined;
  await inWorkspace(app, channel, () =>
    showCodeChannelStatus(app, channel.channelId, "processing"),
  );
  return {
    afterCall: async (_call, result) => result,
    afterScriptCall: async () => {},
    show() {},
    async release() {
      const turn = await findTurn(engineCtx, args.turnId);
      if (turn?.state !== "waiting") return;
      await inWorkspace(app, channel, () =>
        showCodeChannelStatus(app, channel.channelId, "suspended"),
      );
    },
  };
}

export async function settleCodeChannelTurn(
  app: StepStatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  turn: { turnId: string; threadId: string; state: string },
): Promise<boolean> {
  const channel = await readThreadCodeChannel(app, turn.threadId);
  if (!channel) return false;
  if (turn.state !== "completed" && turn.state !== "failed") return true;
  const next = await findOpenTurn(engineCtx, turn.threadId);
  if (next && next.turnId !== turn.turnId) return true;
  await inWorkspace(app, channel, () =>
    endCodeChannelTurn(app, {
      channelId: channel.channelId,
      threadId: turn.threadId,
    }),
  );
  return true;
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

export async function clearTurnStatus(
  app: StatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  turn: { turnId: string; threadId: string },
  inputs: readonly Pick<TurnInputRecord, "source">[],
): Promise<void> {
  const target = slackStatusTarget(inputs);
  if (target) await clearEndedTurnStatus(app, engineCtx, turn, target);
}

async function clearEndedTurnStatus(
  app: StatusApp,
  engineCtx: Pick<EngineContext, "executor">,
  turn: { turnId: string; threadId: string },
  target: StatusTarget,
): Promise<void> {
  const next = await findOpenTurn(engineCtx, turn.threadId);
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
  target: Pick<StatusTarget, "teamId">,
  task: () => T | Promise<T>,
): Promise<T> {
  return runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId: target.teamId },
    task,
  });
}
