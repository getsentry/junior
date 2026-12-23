import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BlockedReport } from "@/chat/blocked-report";
import { getDispatchIdForThread } from "@/chat/agent-dispatch/store";
import { notifyAutomationBlocked } from "@/automations/blocked-notice";
import { readThreadAutomationRun } from "@/threads/automation-run";
import { blockEventAutomation } from "@/automations/events/store";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findRunAnswerTurn } from "@/turn-steps/run-answer";
import { logWarn } from "@/chat/logging";
import { blockScheduledAutomation } from "@/automations/schedules/tasks";

async function blockRunAutomation(
  app: Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  threadId: string,
  blocked: BlockedReport,
): Promise<void> {
  const dispatchId = getDispatchIdForThread(threadId);
  const automation = await readThreadAutomationRun(app, threadId);
  if (!automation) {
    logWarn("automation.block.unresolved", {
      "gen_ai.conversation.id": threadId,
    });
    return;
  }
  const { automationId, kind } = automation;
  const stored =
    kind === "scheduled"
      ? await blockScheduledAutomation(
          app,
          app.sql.db(),
          automationId,
          blocked.missing,
        )
      : await blockEventAutomation(
          app,
          app.sql.db(),
          automationId,
          blocked.missing,
        );
  if (stored) {
    await notifyAutomationBlocked(app, {
      automationId,
      ...(dispatchId ? { dispatchId } : undefined),
      kind,
      reason: blocked.missing,
    });
  }
}

export async function recordRunBlock(
  app: Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  engineCtx: Pick<EngineContext, "executor">,
  message: { threadId: string; turnId: string },
): Promise<void> {
  const run = await findRunAnswerTurn(engineCtx, message.turnId);
  if (
    run?.source.kind !== "event" ||
    run.behavior.tools.reportBlocked !== "automation"
  ) {
    return;
  }
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, run.turn.turnId),
  );
  if (answer && "blocked" in answer) {
    await blockRunAutomation(app, run.turn.threadId, answer.blocked);
  }
}
