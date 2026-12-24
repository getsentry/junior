import type { BaseContext } from "@/base-context";
import { createSlackActor } from "@/chat/actor";
import { readActorIdentityFromSql } from "@/chat/identities/viewer";
import { parseSlackUserId } from "@/chat/slack-format/ids";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

const SLACK_MENTION = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/;

export async function findSlackMentionedUserId(
  app: Pick<BaseContext, "sql" | "state">,
  text: string,
  tenant: { provider: string; providerTenantId: string } | undefined,
): Promise<string | undefined> {
  const slackUserId = parseSlackUserId(SLACK_MENTION.exec(text)?.[1] ?? text);
  if (!slackUserId) return undefined;
  const user =
    tenant?.provider === "slack"
      ? (
          await readActorIdentityFromSql(
            app,
            app.sql.db(),
            createSlackActor(tenant.providerTenantId, slackUserId, undefined),
          )
        )?.user
      : undefined;
  if (!user) {
    throw new ToolInputError(
      `<@${slackUserId}> has no User yet. Assign them by email.`,
    );
  }
  return user.id;
}
