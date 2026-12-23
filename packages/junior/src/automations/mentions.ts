import { automationTaskText } from "@/db/automation-task";
import type { JuniorSqlDatabase } from "@/db/db";
import { resolveMentions } from "@/chat/identities/mentions";
import type { AutomationListItem } from "./schema";

export async function attachAutomationMentions<
  Automation extends AutomationListItem,
>(
  executor: JuniorSqlDatabase,
  automations: readonly Automation[],
): Promise<Automation[]> {
  const mentions = await resolveMentions(
    executor,
    automations.map((automation) => ({
      tenantId: automation.destination.teamId,
      texts: [automationTaskText(automation.task) ?? ""],
    })),
  );
  return automations.map((automation, index) =>
    mentions[index]!.length > 0
      ? { ...automation, mentions: mentions[index] }
      : automation,
  );
}
