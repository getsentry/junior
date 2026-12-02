import type { AppContext } from "@/app/context-types";
import type { ConversationSearchChannelPort } from "@/chat/conversations/search";
import { parseSlackThreadId } from "@/chat/slack/context";
import type { SlackTeamId } from "@/chat/slack/ids";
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
  app: Pick<AppContext, "config" | "stores">,
  teamId: SlackTeamId,
): ConversationSearchChannelPort {
  return {
    ...slackConversationSearchChannelFilter,
    async resolveChannel(input) {
      const target = await resolveSlackChannelRef(app, {
        field: "channel_id",
        value: input,
        teamId,
      });
      return target.channelId;
    },
    async describeMatch(match, options) {
      // A child agent has no Slack thread of its own. It belongs to its root.
      // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
      const reference = parseSlackThreadId(match.rootConversationId);
      if (!reference || reference.channelId !== match.providerDestinationId) {
        return {};
      }
      const url = options.includeUrl
        ? await getSlackMessagePermalink(app, {
            channelId: reference.channelId,
            messageTs: reference.threadTs,
          })
        : undefined;
      return {
        channel_id: reference.channelId,
        ...(match.channelName
          ? { channel_name: match.channelName }
          : undefined),
        ...(url ? { url } : undefined),
      };
    },
  };
}
