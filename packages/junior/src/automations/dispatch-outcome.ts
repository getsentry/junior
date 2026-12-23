import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import { notifyAutomationBlocked } from "@/automations/blocked-notice";
import { blockEventAutomation } from "@/automations/events/store";
import { recordAutomationExecution } from "@/automations/execution-stats";
import { getDispatchThreadId } from "@/chat/agent-dispatch/store";
import type { SettledDispatch } from "@/chat/plugin-hooks/core-registration";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";

function dispatchedEventAutomationId(
  dispatch: Pick<SettledDispatch, "metadata" | "plugin">,
): string | undefined {
  return dispatch.plugin === "junior"
    ? dispatch.metadata?.["eventAutomationId"]
    : undefined;
}

export async function recordDispatchOutcome(
  app: Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  dispatch: SettledDispatch,
  status: "blocked" | "completed" | "failed",
): Promise<void> {
  const automationId = dispatchedEventAutomationId(dispatch);
  if (!automationId) return;
  await recordAutomationExecution(app, automationId, {
    threadId: getDispatchThreadId(dispatch),
    errorMessage: dispatch.errorMessage,
    executionId: dispatch.id,
    nowMs: dispatch.updatedAtMs,
    status,
  });
}

export async function blockDispatchedAutomation(
  app: Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  dispatch: SettledDispatch,
  reason: string,
): Promise<void> {
  const automationId = dispatchedEventAutomationId(dispatch);
  if (!automationId) return;
  if (await blockEventAutomation(app, app.sql.db(), automationId, reason)) {
    await notifyAutomationBlocked(app, {
      automationId,
      dispatchId: dispatch.id,
      kind: "event",
      reason,
    });
  }
}
