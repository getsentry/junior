import type { AppContext } from "@/app/context-types";
import { routeHeldSlackMessages } from "@/chat/ingress/slack-passive-route";
import {
  clearSlackReceipts,
  showStepReceipts,
} from "@/chat/providers/slack/turn-receipts";
import { showStepStatus } from "@/chat/providers/slack/turn-status";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { queueAssistantThreadTitle } from "@/chat/slack/assistant-thread/title-work";
import { postAutomatedTurnLimitNotice } from "@/chat/slack/automated-turn-limit-notice";
import { runDeferredThreadMove } from "@/chat/slack/deferred-thread-move";
import type {
  TurnHooks,
  TurnHookStep,
  TurnProgress,
} from "@/chat/core-hooks/turn-hooks";
import { joinSlackThreads, recordSlackActivity } from "./activity";
import {
  seedSlackThreadMessages,
  trimSlackThreadMessages,
} from "./thread-backfill";

type SlackTurnApp = Pick<
  AppContext,
  | "attachmentStorage"
  | "config"
  | "plugins"
  | "slackAdapter"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

export function slackTurnHooks(app: SlackTurnApp): TurnHooks {
  const withSource: NonNullable<TurnHooks["withSource"]> = async (
    source,
    task,
  ) =>
    source?.kind === "slack"
      ? await runWithSlackInstallation(app, {
          adapter: app.slackAdapter(),
          installation: { teamId: source.teamId },
          task,
        })
      : await task();
  return {
    withSource,
    async afterInputsTaken({ engineCtx, inputs, turn }) {
      await trimSlackThreadMessages(
        { executor: engineCtx.executor, app },
        app.config.bot,
        turn,
        inputs,
      );
    },
    async beforeInputsTaken({ engineCtx, inputs, turn }) {
      const deps = { executor: engineCtx.executor, app };
      await recordSlackActivity(deps, turn);
      await seedSlackThreadMessages(deps, turn, inputs);
    },
    ended: async ({ threadId }) => await runDeferredThreadMove(app, threadId),
    inputsDropped: async (inputs) => await clearSlackReceipts(app, inputs),
    limitReached: async (limit) =>
      await withSource(limit.source, () =>
        postAutomatedTurnLimitNotice(app, limit),
      ),
    progress: async (step) => await showSlackProgress(app, step),
    async stepStarted({ engineCtx, inputs, turn }) {
      await joinSlackThreads(app.state, inputs);
      await queueAssistantThreadTitle(engineCtx, turn, inputs);
    },
    waiting: async ({ engineCtx, threadId }) =>
      await routeHeldSlackMessages(app, engineCtx, threadId),
  };
}

async function showSlackProgress(
  app: SlackTurnApp,
  { engineCtx, inputs, turn }: TurnHookStep,
): Promise<TurnProgress> {
  const status = await showStepStatus(app, engineCtx, {
    turnId: turn.turnId,
    threadId: turn.threadId,
    inputs,
    loadingMessages: app.config.bot.loadingMessages,
  });
  const receipts = await showStepReceipts(app, engineCtx, turn, inputs);
  return {
    afterCall: async (call, result) =>
      receipts.afterCall(
        call,
        status ? await status.afterCall(call, result) : result,
      ),
    async afterScriptCall(call, result) {
      await status?.afterScriptCall(call, result);
      await receipts.afterScriptCall(call, result);
    },
    compacting: () => status?.show("Compacting context"),
    async release() {
      await status?.release();
      await receipts.release();
    },
  };
}
