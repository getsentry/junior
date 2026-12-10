import type { AppContext } from "@/app/context-types";
import type { InboxItem } from "@/inbox/store";
import type { JuniorSqlDatabase } from "@/db/db";
import { resolveMentions } from "../api/mentions";
import type { ActorIdentity } from "../conversations/schema/conversation";
import { inboxItemQuestion } from "@/inbox/request";
import { inboxItemHeadline } from "@/inbox/subject-heads";
import { userInputQuestionText } from "@/inbox/user-input-request";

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
