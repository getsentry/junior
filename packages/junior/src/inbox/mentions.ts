import type { InboxItem } from "@/inbox-items/store";
import type { JuniorSqlDatabase } from "@/db/db";
import { resolveMentions } from "@/chat/identities/mentions";
import type { ActorIdentity } from "@/chat/identities/schema/actor-identity";
import { inboxItemQuestion } from "@/questions/request";
import { inboxItemHeadline } from "@/inbox-items/subject-heads";
import { userInputQuestionText } from "@/questions/user-input-request";

export async function readInboxItemMentions(
  executor: JuniorSqlDatabase,
  items: readonly InboxItem[],
): Promise<ActorIdentity[][]> {
  return resolveMentions(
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
