import type { BaseContext } from "@/base-context";
import { findUserByEmailFromSql } from "@/chat/identities/viewer";
import type { JuniorDatabase } from "@/db/db";
import type { ProviderTenant } from "@/threads/access";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export const EVERYONE_ASSIGNEE = "everyone";

export type FindMentionedUserId = (
  text: string,
  tenant: ProviderTenant | undefined,
) => Promise<string | undefined>;

export async function resolveAssignee(
  app: Pick<BaseContext, "state">,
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
