import type { AppContext } from "@/app/context-types";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import type { InboxItemToolServices } from "@/chat/inbox-items/tool-support";
import type { ProviderTenant } from "@/api/conversations/access";
import { createSlackActor } from "@/chat/actor";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { readActorIdentityFromSql } from "@/chat/plugins/viewer";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { parseSlackUserId } from "./ids";

const SLACK_MENTION = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/;

/**
 * Find the Junior User of a Slack mention, such as `<@U123>` or `U123`, in
 * one Slack workspace. Return undefined when the text is not a Slack user.
 * Throw a `ToolInputError` when the person has no Junior User in the
 * workspace of `tenant`, so an agent assigns them by email instead.
 */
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

/**
 * The Slack services of the Inbox item tools: Slack mentions resolve to
 * Users, and Slack cards show each change. A Slack Turn has the token of its
 * workspace. Other runs use the default bot token.
 */
export function createSlackInboxItemToolServices(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  queue: () => ConversationWorkQueue,
): InboxItemToolServices {
  return {
    findMentionedUserId: (text, tenant) =>
      findSlackMentionedUserId(app, text, tenant),
    queue,
    show: createInboxItemShow(app),
  };
}
