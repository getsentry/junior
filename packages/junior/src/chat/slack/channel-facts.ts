// The channel facts of a Slack message: its type, name, topic and
// description. Main's Slack Turn and core's Slack ingress both read them.
import type { AppContext } from "@/app/context-types";
import type { Message } from "chat";
import { getConversationInfo } from "@/chat/slack/channel";
import { SlackActionError } from "@/chat/slack/client";
import {
  resolveSlackChannelTypeFromMessage,
  slackChannelTypeFromConversationInfo,
  type SlackEventChannelType,
} from "@/chat/slack/conversation-context";
import { parseSlackChannelId } from "@/chat/slack/ids";

/** Slack channel facts for one Turn. */
export interface SlackChannelFacts {
  channelType?: SlackEventChannelType | undefined;
  name?: string | undefined;
  topic?: string | undefined;
  description?: string | undefined;
}

/**
 * Return the Slack channel type, name, topic, and description of a message
 * with one `conversations.info` call.
 *
 * Slack delivers a channel mention as two events with the same `ts`: `message`
 * has `channel_type`, and `app_mention` does not. Junior stores the event that
 * arrives first. When that event has no `channel_type`, the live conversation
 * metadata supplies it, so the turn does not depend on the order of the two
 * events.
 */
export async function resolveSlackChannelFacts(
  app: Pick<AppContext, "config">,
  message: Message,
  channelId: string | undefined,
): Promise<SlackChannelFacts> {
  const eventChannelType = resolveSlackChannelTypeFromMessage(message);
  const slackChannelId = parseSlackChannelId(channelId);
  if (!slackChannelId) {
    return { channelType: eventChannelType };
  }
  try {
    const info = await getConversationInfo(app, slackChannelId);
    return {
      channelType:
        eventChannelType ?? slackChannelTypeFromConversationInfo(info),
      name: info.name,
      topic: info.topic,
      description: info.description,
    };
  } catch (error) {
    // Slack can refuse the lookup, for example when an install has no read
    // scope for this conversation. The turn then has no confirmed visibility.
    if (error instanceof SlackActionError) {
      return { channelType: eventChannelType };
    }
    throw error;
  }
}
