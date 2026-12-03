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
import type { EngineContext } from "@/core/engine-context";
import { findTurnInputs, type TurnInputRecord } from "@/core/turn/inbox";
import { findOpenTurn, findTurn } from "@/core/turn/state";
import { inputSource } from "@/turn-steps/input-source";

type StatusApp = Pick<AppContext, "config" | "slackAdapter" | "state">;

/** The Slack thread that shows a Turn's status. */
type StatusTarget = { teamId: string; channelId: string; threadTs: string };

/** The status of one step, which the step releases when it ends. */
type StepStatus = { release(): Promise<void> };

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
    // The session binds the workspace's token, so its refreshes need no
    // installation context.
    const session = await inWorkspace(app, target, () => {
      const created = createSlackAdapterAssistantStatusSession({
        channelId: target.channelId,
        threadTs: target.threadTs,
        getSlackAdapter: () => app.slackAdapter(),
        loadingMessages: args.loadingMessages,
      });
      created.update();
      return created;
    });
    return {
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
