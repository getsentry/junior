import type { AppContext } from "@/app/context-types";
import type { Message } from "chat";
import { getThreadInfo } from "@/chat/slack/channel";
import { SlackActionError } from "@/chat/slack/client";
import {
  resolveSlackChannelTypeFromMessage,
  slackChannelTypeFromThreadInfo,
  type SlackEventChannelType,
} from "@/chat/slack/channel-context";
import { parseSlackChannelId } from "@/chat/slack/ids";

export interface SlackChannelFacts {
  channelType?: SlackEventChannelType | undefined;
  name?: string | undefined;
  topic?: string | undefined;
  description?: string | undefined;
}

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
    const info = await getThreadInfo(app, slackChannelId);
    return {
      channelType: eventChannelType ?? slackChannelTypeFromThreadInfo(info),
      name: info.name,
      topic: info.topic,
      description: info.description,
    };
  } catch (error) {
    if (error instanceof SlackActionError) {
      return { channelType: eventChannelType };
    }
    throw error;
  }
}
