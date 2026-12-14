import type { AppContext } from "@/app/context-types";
import type { BlockedReport } from "@/chat/child-agents/blocked-report";
import { getDispatchIdForThread } from "@/chat/agent-dispatch/store";
import { notifyAutomationBlocked } from "@/automations/blocked-notice";
import { readThreadAutomationRun } from "@/automations/thread-run";
import { blockEventAutomation } from "@/automations/events/store";
import { logWarn } from "@/chat/logging";
import { blockScheduledAutomation } from "@/automations/schedules/tasks";

export async function blockRunAutomation(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  conversationId: string,
  blocked: BlockedReport,
): Promise<void> {
  const dispatchId = getDispatchIdForThread(conversationId);
  const automation = await readThreadAutomationRun(app, conversationId);
  if (!automation) {
    logWarn("automation.block.unresolved", {
      "gen_ai.conversation.id": conversationId,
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
