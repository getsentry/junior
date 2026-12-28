import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { SlackDestination } from "@sentry/junior-plugin-api";
import { getLocationConfigurationService } from "@/chat/configuration/location";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { SlackActionError } from "@/chat/slack-format/action-error";
import { logWarn } from "@/chat/logging";
import {
  getSlackErrorObservabilityAttributes,
  isRetryableSlackPostError,
} from "@/chat/slack/errors";
import type { MessageCard } from "@/threads/cards";
import type { ReplyAttribution } from "@sentry/junior-plugin-api";
import { sendSlackReply } from "@/chat/slack/reply";
import {
  DeliveryRejectedError,
  DeliveryRetryableError,
} from "@/delivery/deliver";

export function createSlackSender(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: {
    getSlackAdapter: () => SlackAdapter;
  },
) {
  return async (reply: {
    threadId: string;
    destination: SlackDestination;
    text: string;
    cards?: MessageCard[];
    replyAttribution?: ReplyAttribution;
  }): Promise<{
    providerMessageId?: string;
    providerThreadId?: string;
  }> => {
    const { channelId, teamId, threadTs } = reply.destination;
    let messageIds: string[];
    try {
      messageIds = await runWithSlackInstallation(app, {
        adapter: args.getSlackAdapter(),
        installation: { teamId },
        task: async () =>
          sendSlackReply(app, {
            cards: reply.cards,
            channelId,
            threadTs,
            threadId: reply.threadId,
            formatting: {
              configuration: await getLocationConfigurationService(app, {
                platform: "slack",
                teamId,
                channelId,
              }).resolveValues(),
              teamId,
            },
            replyAttribution: reply.replyAttribution,
            text: reply.text,
          }),
      });
    } catch (error) {
      if (isRetryableSlackPostError(error)) {
        throw new DeliveryRetryableError("Slack did not take the reply", {
          cause: error,
        });
      }
      logWarn("slack.thread.post.failed", {
        "gen_ai.conversation.id": reply.threadId,
        "app.slack.reply_stage": "thread_reply",
        ...getSlackErrorObservabilityAttributes(error),
      });
      if (
        error instanceof SlackActionError &&
        error.code === "read_only_channel"
      ) {
        throw new DeliveryRejectedError("The Slack channel is read-only", {
          cause: error,
          notify: false,
        });
      }
      throw error;
    }
    const providerMessageId = messageIds.at(-1);
    const providerThreadId = threadTs ? undefined : messageIds[0];
    return {
      ...(providerMessageId ? { providerMessageId } : undefined),
      ...(providerThreadId ? { providerThreadId } : undefined),
    };
  };
}
