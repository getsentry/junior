import type { AppContext } from "@/app/context-types";
import type { MessageCard } from "@/threads/cards";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Location } from "@/threads/location";
import { commitAcceptedReply } from "@/threads/projection";
import type { ProviderThreadReference } from "@/threads/sql/bindings";
import { logException } from "@/chat/logging";
import {
  markThreadMessage,
  recordDeliveredAssistantMessage,
} from "@/chat/services/thread-memory";
import { persistWithRetry } from "@/chat/services/persist-retry";
import type { ThreadState } from "@/chat/state/thread";

/** Facts returned after provider Delivery. */
export type DeliveryResult = {
  providerMessageId?: string;
  providerConversationBindings?: ProviderThreadReference[];
};

/**
 * Deliver one Message through the provider that owns its Location.
 *
 * TODO(dcramer): Delete DeliveryResult and DeliverMessage after the core Turn
 * lifecycle stores completed assistant Messages and the mailbox worker can
 * accept provider Delivery directly.
 */
export type DeliverMessage = (input: {
  cards?: MessageCard[];
  conversationId: string;
  location: Location;
  text: string;
}) => Promise<DeliveryResult>;

/** Store one assistant Message and its Agent history. */
export async function commitAssistantMessage(
  app: Pick<AppContext, "sql" | "state">,
  args: {
    /** The bot name, as the author of the Message. */
    assistantName: string;
    cards?: MessageCard[];
    agentMessage?: AssistantMessage;
    conversation: ThreadState;
    conversationId: string;
    deliveryResult?: DeliveryResult;
    sessionId: string;
    source?: "slack" | "web";
    text: string;
    userMessageId: string;
  },
): Promise<void> {
  const threadMessageId = recordDeliveredAssistantMessage({
    assistantName: args.assistantName,
    cards: args.cards,
    conversation: args.conversation,
    sessionId: args.sessionId,
    source: args.source,
    text: args.text,
    userMessageId: args.userMessageId,
  });
  if (args.deliveryResult?.providerMessageId) {
    // TODO(dcramer): Remove this Slack-only branch after Message update can
    // store a provider Message ID.
    markThreadMessage(args.conversation, threadMessageId, {
      slackTs: args.deliveryResult.providerMessageId,
    });
  }
  try {
    await persistWithRetry(() =>
      commitAcceptedReply(app, {
        ...(args.agentMessage
          ? { agentMessage: args.agentMessage }
          : undefined),
        conversation: args.conversation,
        conversationMessageId: threadMessageId,
        conversationId: args.conversationId,
        providerConversationBindings:
          args.deliveryResult?.providerConversationBindings,
      }),
    );
  } catch (error) {
    logException(error, "conversation.assistant.message_persist.failed");
  }
}
