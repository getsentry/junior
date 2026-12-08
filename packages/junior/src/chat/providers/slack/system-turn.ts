import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { StateAdapter } from "chat";
import type { DeliverMessage } from "@/chat/task-execution/assistant-message";
import { RetryableDeliveryError } from "@/chat/agent/types";
import { getLocationConfigurationService } from "@/chat/runtime/conversation-state";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { isRetryableSlackPostError } from "@/chat/slack/errors";
import { resolveSlackReplyTarget, sendSlackReply } from "@/chat/slack/reply";

/**
 * Deliver system Turn output to Slack without a webhook Message.
 *
 * TODO(dcramer): Replace this Location-taking function with Delivery bound to one
 * Location after Event work supplies Delivery before the Run.
 */
export function createSlackSystemTurnDelivery(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: {
    getSlackAdapter: () => SlackAdapter;
    state?: StateAdapter | undefined;
  },
): DeliverMessage {
  return async ({ conversationId, location, text, cards }) => {
    if (location.provider !== "slack") {
      throw new Error(
        `Slack system Turn cannot deliver to ${String(location.provider)} Location`,
      );
    }
    let messageIds: string[];
    try {
      messageIds = await runWithSlackInstallation(app, {
        adapter: args.getSlackAdapter(),
        installation: { teamId: location.teamId },
        state: args.state,
        task: async () =>
          await sendSlackReply(app, {
            ...resolveSlackReplyTarget({ destination: location, location }),
            cards,
            conversationId,
            // Plugin formatting reads the Location defaults, as Slack Turns do.
            formatting: {
              configuration: await getLocationConfigurationService(app, {
                platform: "slack",
                teamId: location.teamId,
                channelId: location.channelId,
              }).resolveValues(),
              teamId: location.teamId,
            },
            text,
          }),
      });
    } catch (error) {
      if (isRetryableSlackPostError(error)) {
        throw new RetryableDeliveryError(error);
      }
      throw error;
    }
    const providerMessageId = messageIds.at(-1);
    const providerConversationId = location.threadTs ?? messageIds[0];
    return {
      ...(providerMessageId ? { providerMessageId } : undefined),
      ...(providerConversationId
        ? {
            providerConversationBindings: [
              {
                provider: "slack",
                providerDestinationId: location.channelId,
                providerTenantId: location.teamId,
                providerConversationId,
              },
            ],
          }
        : undefined),
    };
  };
}
