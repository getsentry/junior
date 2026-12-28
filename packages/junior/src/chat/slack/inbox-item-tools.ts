import type { AppContext } from "@/app/context-types";
import { findSlackMentionedUserId } from "@/chat/identities/slack-mentioned-user";
import { createInboxItemShow } from "@/chat/slack/inbox-item-show";
import type { InboxItemToolServices } from "@/inbox/tool-support";

export function createSlackInboxItemToolServices(
  app: Pick<
    AppContext,
    | "apns"
    | "config"
    | "plugins"
    | "slackWorkspace"
    | "sql"
    | "state"
    | "stores"
  >,
): InboxItemToolServices {
  return {
    findMentionedUserId: (text, tenant) =>
      findSlackMentionedUserId(app, text, tenant),
    show: createInboxItemShow(app),
  };
}
