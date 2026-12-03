import type { AppContext } from "@/app/context-types";
import { automationTaskText } from "@/chat/automations/task";
import type { JuniorSqlDatabase } from "@/db/db";
import { resolveMentions } from "../mentions";
import type { AutomationListItem } from "../schema/automation";

/** Attach the people that each Automation instruction or context mentions, resolved at read time. */
export async function attachAutomationMentions<
  Automation extends AutomationListItem,
>(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  executor: JuniorSqlDatabase,
  automations: readonly Automation[],
): Promise<Automation[]> {
  const mentions = await resolveMentions(
    app,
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
