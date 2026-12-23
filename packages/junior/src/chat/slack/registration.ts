import { runBestEffort } from "@/chat/logging";
import type { CoreRegistration } from "@/chat/plugin-hooks/core-registration";
import { runWithSlackInstallation } from "./adapter-context";
import { postSlackDetachNotice, postSlackMovedNotice } from "./detach-notice";
import { slackTurnHooks } from "./turn/hooks";
import {
  resolveSlackMessageLink,
  SLACK_MESSAGE_LINK_FILTER,
} from "./message-card";

export function slackMessagesRegistration(
  app: Parameters<typeof slackTurnHooks>[0],
): CoreRegistration {
  return {
    manifest: {
      name: "slack-messages",
      displayName: "Slack messages",
      description: "Cards for links to Slack messages",
    },
    coreHooks: {
      turns: slackTurnHooks(app),
      async threadDeliveryChanged({ paused, person, thread }) {
        const { location, threadId } = thread;
        if (!paused || location?.provider !== "slack") return;
        await runBestEffort(
          () =>
            runWithSlackInstallation(app, {
              adapter: app.slackAdapter(),
              installation: { teamId: location.teamId },
              task: () =>
                postSlackDetachNotice(app, {
                  actorName: person.displayName ?? person.email,
                  threadId,
                  location,
                }),
            }),
          "conversation.detach_notice.failed",
          { "app.conversation.id": threadId },
        );
      },
      async threadSpaceChanged({ thread: { location, threadId } }) {
        if (location?.provider !== "slack") return;
        await runBestEffort(
          () =>
            runWithSlackInstallation(app, {
              adapter: app.slackAdapter(),
              installation: { teamId: location.teamId },
              task: () => postSlackMovedNotice(app, { threadId, location }),
            }),
          "conversation.moved_notice.failed",
          { "app.conversation.id": threadId },
        );
      },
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
