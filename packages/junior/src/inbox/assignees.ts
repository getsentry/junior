import type { AppContext } from "@/app/context-types";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { ProviderTenant } from "@/conversations/access";
import { findUserByEmailFromSql } from "@/chat/plugins/viewer";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAutomations,
  juniorConversationParticipants,
  juniorConversations,
  juniorIdentities,
} from "@/db/schema";

/** Text that names Everyone in the agent's Inbox tools. */
export const EVERYONE_ASSIGNEE = "everyone";

/**
 * Find the Junior User of a chat mention, such as `<@U123>`, in one provider
 * tenant. Return undefined when the text is not a mention. Throw a
 * `ToolInputError` when it is a mention without a Junior User. App setup
 * supplies the provider version.
 */
export type FindMentionedUserId = (
  text: string,
  tenant: ProviderTenant | undefined,
) => Promise<string | undefined>;

/**
 * Resolve one assignee: Everyone, an email, or a mention. A mention must be
 * in the tenant of the item.
 */
export async function resolveAssignee(
  app: Pick<AppContext, "state">,
  db: JuniorDatabase,
  value: string,
  tenant: ProviderTenant | undefined,
  findMentionedUserId: FindMentionedUserId,
): Promise<{ everyone: true } | { userId: string }> {
  const text = value.trim();
  if (text.toLowerCase() === EVERYONE_ASSIGNEE) return { everyone: true };
  const mentionedUserId = await findMentionedUserId(text, tenant);
  if (mentionedUserId) return { userId: mentionedUserId };
  if (text.includes("@")) {
    const user = await findUserByEmailFromSql(app, db, text);
    if (!user) {
      throw new ToolInputError(
        `No User has the email ${text}. Use their mention, such as <@U123>, or another email.`,
      );
    }
    return { userId: user.id };
  }
  throw new ToolInputError(
    `Unknown assignee ${JSON.stringify(text)}. Use ${EVERYONE_ASSIGNEE}, an email, or a mention such as <@U123>.`,
  );
}

// Participant rows belong to the root, so a child id reads its root's rows.
async function participantUserIds(
  db: JuniorDatabase,
  conversationIds: readonly string[],
  condition: SQL,
): Promise<string[]> {
  const rows = await db
    .select({ userId: juniorConversationParticipants.userId })
    .from(juniorConversationParticipants)
    .innerJoin(
      juniorConversations,
      eq(
        juniorConversationParticipants.rootConversationId,
        sql`coalesce(${juniorConversations.rootConversationId}, ${juniorConversations.conversationId})`,
      ),
    )
    .where(
      and(
        inArray(juniorConversations.conversationId, [...conversationIds]),
        condition,
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * Return the active Participants of a Conversation: the people who have not
 * left it.
 */
export async function activeParticipantUserIds(
  db: JuniorDatabase,
  conversationId: string,
): Promise<string[]> {
  return await participantUserIds(
    db,
    [conversationId],
    isNull(juniorConversationParticipants.leftAt),
  );
}

/** Return the User who created an Automation, if Junior knows them. */
export async function automationCreatorUserId(
  db: JuniorDatabase,
  automationId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ userId: juniorIdentities.userId })
    .from(juniorAutomations)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorAutomations.creatorIdentityId),
    )
    .where(eq(juniorAutomations.id, automationId))
    .limit(1);
  return row?.userId ?? undefined;
}
