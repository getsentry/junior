import type { AppContext } from "@/app/context-types";
import type { Target } from "@/chat/tool-support/action-description";
import { getThreadInfo } from "@/chat/slack/channel";
import { getSlackClient, withSlackRetries } from "@/chat/slack/client";
import { parseSlackChannelId } from "@/chat/slack-format/ids";
import { mapBounded } from "@/fan-out";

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

export async function slackFileTarget(
  app: Pick<AppContext, "config">,
  kind: "canvas" | "list",
  fileId: string,
): Promise<Target> {
  const unknown: Target = { ref: `Slack ${kind} ${fileId}`, audience: "world" };
  try {
    const { file } = await withSlackRetries(
      () => getSlackClient(app).files.info({ file: fileId }),
      3,
      { action: "files.info", idempotent: true },
    );
    if (!file) return unknown;
    const channels = await mapBounded(
      [...(file.channels ?? []), ...(file.groups ?? []), ...(file.ims ?? [])],
      async (channel) => await slackChannelTarget(app, channel),
    );
    const open =
      file.public_url_shared === true ||
      channels.some((channel) => channel.audience === "world");
    return {
      ref: `Slack ${kind} ${file.title ?? fileId}`,
      audience: open ? "world" : "internal",
    };
  } catch {
    return unknown;
  }
}
