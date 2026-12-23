import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  resolveSlackMessageLink,
  SLACK_MESSAGE_LINK_FILTER,
} from "./message-card";

export function slackMessagesRegistration(
  app: Pick<
    AppContext,
    "config" | "slackAdapter" | "slackTeamDomains" | "slackUsers" | "state"
  >,
): PluginRegistration {
  return {
    manifest: {
      name: "slack-messages",
      displayName: "Slack messages",
      description: "Cards for links to Slack messages",
    },
    objectLinks: [
      {
        cacheCards: true,
        canView: async () => true,
        filters: [SLACK_MESSAGE_LINK_FILTER],
        objectTypes: ["message"],
        resolve: (ctx, url) => resolveSlackMessageLink(app, ctx.viewer, url),
      },
    ],
  };
}
