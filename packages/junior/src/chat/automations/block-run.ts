import type { AppContext } from "@/app/context-types";
import type { BlockedReport } from "@/chat/child-agents/blocked-report";
import { getDispatchIdForConversation } from "@/chat/agent-dispatch/store";
import { notifyAutomationBlocked } from "@/chat/automations/blocked-notice";
import { readConversationAutomationRun } from "@/chat/automations/conversation-run";
import { blockEventAutomation } from "@/chat/event-automations/store";
import { logWarn } from "@/chat/logging";
import { blockScheduledAutomation } from "@/chat/scheduled-automations/tasks";

/**
 * Block the Automation of a run from a later Turn of the run, such as a Watch
 * Event or child result Turn. The dispatch Turn blocks through its dispatch
 * outcome. Its creator is told when the block is first stored.
 */
export async function blockRunAutomation(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  conversationId: string,
  blocked: BlockedReport,
): Promise<void> {
  const dispatchId = getDispatchIdForConversation(conversationId);
  const automation = await readConversationAutomationRun(app, conversationId);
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
