import type { AppContext } from "@/app/context-types";
import type { ThreadSearchChannelPort } from "@/threads/search";
import { parseSlackThreadId } from "@/chat/slack-format/message-context";
import type { SlackTeamId } from "@/chat/slack-format/ids";
import { getSlackMessagePermalink } from "@/chat/slack/outbound";
import {
  resolveSlackChannelRef,
  slackChannelRefParam,
} from "@/chat/slack/tool-support/channel-target";

export const slackThreadSearchChannelFilter = {
  channelFilterSchema: slackChannelRefParam,
};

export function createSlackThreadSearchChannelPort(
  app: Pick<AppContext, "config" | "stores">,
  teamId: SlackTeamId,
): ThreadSearchChannelPort {
  return {
    ...slackThreadSearchChannelFilter,
    async resolveChannel(input) {
      const target = await resolveSlackChannelRef(app, {
        field: "channel_id",
        value: input,
        teamId,
      });
      return target.channelId;
    },
    async describeMatch(match, options) {
      // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
      const reference = parseSlackThreadId(match.rootThreadId);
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
