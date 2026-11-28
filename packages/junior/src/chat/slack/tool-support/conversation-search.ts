import type { ConversationSearchChannelPort } from "@/chat/conversations/search";
import { parseSlackChannelId, type SlackTeamId } from "@/chat/slack/ids";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import { getSlackMessagePermalink } from "@/chat/slack/outbound";
import {
  resolveSlackChannelRef,
  slackChannelRefParam,
} from "@/chat/slack/tool-support/channel-target";

/** Slack channel filter of Conversation search. Its schema is part of the tool definition. */
export const slackConversationSearchChannelFilter = {
  channelFilterSchema: slackChannelRefParam,
};

/** Create Slack-owned channel filtering and match details for Conversation search. */
export function createSlackConversationSearchChannelPort(
  teamId: SlackTeamId,
): ConversationSearchChannelPort {
  return {
    ...slackConversationSearchChannelFilter,
    async resolveChannel(input) {
      const target = await resolveSlackChannelRef({
        field: "channel_id",
        value: input,
        teamId,
      });
      return target.channelId;
    },
    async describeMatch(match, options) {
      // A child agent has no Slack thread of its own. It belongs to its root.
      const location = match.rootLocation;
      if (location?.provider !== "slack") {
        return {};
      }
      const channelId = parseSlackChannelId(location.channelId);
      const threadTs = parseSlackMessageTs(location.threadTs);
      const url =
        options.includeUrl && channelId && threadTs
          ? await getSlackMessagePermalink({ channelId, messageTs: threadTs })
          : undefined;
      return {
        channel_id: location.channelId,
        ...(match.channelName
          ? { channel_name: match.channelName }
          : undefined),
        ...(url ? { url } : undefined),
      };
    },
  };
}
