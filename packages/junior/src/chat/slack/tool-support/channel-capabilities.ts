import { isThreadChannel, isThreadScopedChannel } from "@/chat/slack/client";

export interface ChannelCapabilities {
  canCreateCanvas: boolean;
  canSendFiles: boolean;
  canPostToChannel: boolean;
  canAddReactions: boolean;
}

export function resolveChannelCapabilities(
  channelId: string | undefined,
): ChannelCapabilities {
  return {
    canCreateCanvas: isThreadScopedChannel(channelId),
    canSendFiles: isThreadScopedChannel(channelId),
    canPostToChannel: isThreadChannel(channelId),
    canAddReactions: isThreadScopedChannel(channelId),
  };
}
