import type { AppContext } from "@/app/context-types";
import type { Target } from "@/chat/guardian/guardian";
import { getThreadInfo } from "@/chat/slack/channel";
import { parseSlackChannelId } from "@/chat/slack/ids";

export async function slackChannelTarget(
  app: Pick<AppContext, "config">,
  channel: string,
): Promise<Target> {
  const unknown: Target = {
    ref: `Slack channel ${channel}`,
    audience: "world",
  };
  const channelId = parseSlackChannelId(channel);
  if (!channelId) return unknown;
  try {
    const info = await getThreadInfo(app, channelId);
    return {
      ref: info.name
        ? `Slack channel #${info.name}`
        : `Slack channel ${channelId}`,
      audience: info.isExtShared ? "world" : "internal",
    };
  } catch {
    return unknown;
  }
}
