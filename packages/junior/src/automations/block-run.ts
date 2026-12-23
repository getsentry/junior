import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BlockedReport } from "@/chat/blocked-report";
import { getDispatchIdForThread } from "@/chat/agent-dispatch/store";
import { notifyAutomationBlocked } from "@/automations/blocked-notice";
import { readThreadAutomationRun } from "@/automations/thread-run";
import { blockEventAutomation } from "@/automations/events/store";
import { logWarn } from "@/chat/logging";
import { blockScheduledAutomation } from "@/automations/schedules/tasks";

export async function blockRunAutomation(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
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
