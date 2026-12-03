import type { AppContext } from "@/app/context-types";
import type { InboxItem } from "@/chat/inbox-items/store";
import type { JuniorSqlDatabase } from "@/db/db";
import { resolveMentions } from "../mentions";
import type { ActorIdentity } from "../schema/conversation";
import { inboxItemQuestion } from "@/chat/inbox-items/request";
import { inboxItemHeadline } from "@/chat/inbox-items/subject-heads";
import { userInputQuestionText } from "@/chat/inbox-items/user-input-request";

/**
 * Resolve the people that each Inbox item's headline, body, and question
 * mention, in item order. Agents name people as Slack `<@U123>` mentions.
 */
export async function readInboxItemMentions(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  executor: JuniorSqlDatabase,
  items: readonly InboxItem[],
): Promise<ActorIdentity[][]> {
  return resolveMentions(
    app,
    executor,
    items.map((item) => ({
      tenantId:
        item.tenant?.provider === "slack"
          ? item.tenant.providerTenantId
          : undefined,
      texts: [inboxItemHeadline(item), item.body, questionText(item)],
    })),
  );
}

function questionText(item: InboxItem): string | undefined {
  const question = inboxItemQuestion(item.request);
  return question ? userInputQuestionText(question) : undefined;
}
