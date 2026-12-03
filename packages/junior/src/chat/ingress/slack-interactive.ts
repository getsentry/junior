import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { Message, StateAdapter } from "chat";
import { parseActorUserId } from "@/chat/actor";
import { unlinkProvider } from "@/chat/credentials/unlink-provider";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";
import { logException, withSpan } from "@/chat/logging";
import { publishAppHomeView } from "@/chat/slack/app-home";
import { getSlackClient } from "@/chat/slack/client";
import { getWorkspaceTeamId } from "@/chat/slack/workspace-context";
import {
  parseSlackInboxItemClick,
  SLACK_INBOX_ITEM_VIEW_ID,
} from "@/chat/slack/inbox-item-card";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import {
  handleSlackInboxItemClick,
  handleSlackInboxItemSubmission,
} from "./slack-inbox-item";
import {
  handleSlackContinueHereClick,
  SLACK_CONTINUE_HERE_ACTION_ID,
} from "./slack-conversation-unfurl";
import type { SlackInteractionInputFacts } from "./slack-interaction-input";
import type { SlackInteractivePayload } from "./slack-payload";

function requireSlackPayloadUserId(
  value: string | null | undefined,
  source: string,
): string {
  const userId = parseActorUserId(value);
  if (!userId) {
    throw new Error(`${source} is missing a Slack user id`);
  }
  return userId;
}

async function handleAppHomeDisconnect(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "skillDiscovery" | "sql" | "state"
  >,
  args: {
    provider: string;
    userId: string;
    userTokenStore: UserTokenStore;
  },
): Promise<void> {
  await withSpan(
    "chat.app_home_disconnect",
    "chat.app_home_disconnect",
    { userId: args.userId },
    async () => {
      try {
        await unlinkProvider(
          app,
          args.userId,
          args.provider,
          args.userTokenStore,
          getWorkspaceTeamId(),
        );
      } catch (error) {
        logException(error, "app_home.disconnect_unlink.failed", {
          "app.credential.provider": args.provider,
        });
      }

      try {
        await publishAppHomeView(
          app,
          getSlackClient(app),
          args.userId,
          args.userTokenStore,
        );
      } catch (error) {
        logException(error, "app_home.disconnect_publish.failed", {
          "app.credential.provider": args.provider,
        });
      }
    },
  );
}

/**
 * Handle Slack interactions from App Home, Inbox item cards, and dashboard
 * link previews: block actions and submitted forms.
 */
export async function handleSlackInteractivePayload(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    adapter: SlackAdapter;
    /** The bot's `userName`, for notes to the person who clicked. */
    botName: string;
    payload: SlackInteractivePayload;
    isAuthorAllowed: (userId: string) => Promise<boolean>;
    persistMessage: (
      message: Message,
      facts?: SlackInteractionInputFacts,
    ) => Promise<void>;
    queue: ConversationWorkQueue;
    state: StateAdapter;
    userTokenStore: UserTokenStore;
  },
): Promise<void> {
  const spanAttributes = { userId: args.payload.user?.id?.trim() || undefined };
  if (
    args.payload.type === "view_submission" &&
    args.payload.view?.callback_id === SLACK_INBOX_ITEM_VIEW_ID
  ) {
    await withSpan(
      "chat.slack_inbox_item_submit",
      "chat.slack_inbox_item_submit",
      spanAttributes,
      () =>
        handleSlackInboxItemSubmission(app, {
          payload: args.payload,
          services: args,
        }),
    );
    return;
  }
  if (args.payload.type !== "block_actions") {
    return;
  }

  /* oxlint-disable no-await-in-loop -- Handle clicks in the order Slack sent them. */
  for (const action of args.payload.actions ?? []) {
    const click = parseSlackInboxItemClick(action);
    if (click) {
      await withSpan(
        "chat.slack_inbox_item_click",
        "chat.slack_inbox_item_click",
        spanAttributes,
        () =>
          handleSlackInboxItemClick(app, {
            action,
            click,
            payload: args.payload,
            services: args,
          }),
      );
      return;
    }
  }
  /* oxlint-enable no-await-in-loop */

  const continueHere = args.payload.actions?.find(
    (candidate) => candidate.action_id === SLACK_CONTINUE_HERE_ACTION_ID,
  );
  if (continueHere) {
    await withSpan(
      "chat.slack_continue_here_click",
      "chat.slack_continue_here_click",
      spanAttributes,
      () =>
        handleSlackContinueHereClick(app, {
          botName: args.botName,
          isAuthorAllowed: args.isAuthorAllowed,
          payload: args.payload,
          state: args.state,
          value: continueHere.value,
        }),
    );
    return;
  }

  const disconnect = args.payload.actions?.find(
    (candidate) => candidate.action_id === "app_home_disconnect",
  );
  const provider = disconnect?.selected_option?.value ?? disconnect?.value;
  if (!provider) {
    return;
  }
  await handleAppHomeDisconnect(app, {
    provider,
    userId: requireSlackPayloadUserId(
      args.payload.user?.id,
      "Slack app home disconnect payload",
    ),
    userTokenStore: args.userTokenStore,
  });
}
