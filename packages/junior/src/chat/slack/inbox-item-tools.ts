import type { AppContext } from "@/app/context-types";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import type { InboxItemToolServices } from "@/inbox/tool-support";
import type { ProviderTenant } from "@/threads/access";
import { createSlackActor } from "@/chat/actor";
import { readActorIdentityFromSql } from "@/chat/plugins/viewer";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { parseSlackUserId } from "./ids";

const SLACK_MENTION = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/;

export async function findSlackMentionedUserId(
  app: Pick<AppContext, "sql" | "state">,
  text: string,
  tenant: ProviderTenant | undefined,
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

export function createSlackInboxItemToolServices(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
): InboxItemToolServices {
  return {
    findMentionedUserId: (text, tenant) =>
      findSlackMentionedUserId(app, text, tenant),
    show: createInboxItemShow(app),
  };
}
