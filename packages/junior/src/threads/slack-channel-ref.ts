import type { ThreadsContext } from "@/threads/context";
import {
  parseSlackChannelId,
  parseSlackChannelReferenceId,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack-format/ids";
import * as z from "zod";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export interface ResolvedSlackChannelTarget {
  channelId: SlackChannelId;
  channelName?: string;
}

const SLACK_CHANNEL_REF_MAX_LENGTH = 160;

export const slackChannelRefParam = z
  .string()
  .trim()
  .min(1)
  .max(SLACK_CHANNEL_REF_MAX_LENGTH)
  .describe(
    "Slack channel id (`C123`), mention (`<#C123>` / `<#C123|name>`), Slack reference (`slack:C123`), or a channel name you already know in this workspace.",
  );

export async function resolveSlackChannelRef(
  app: Pick<ThreadsContext, "stores">,
  input: {
    field: string;
    value: string;
    teamId: SlackTeamId;
  },
): Promise<ResolvedSlackChannelTarget> {
  const trimmed = input.value.trim();
  if (!trimmed) {
    throw new ToolInputError(
      `Invalid \`${input.field}\`. Use a channel id (\`C123\`), a Slack mention (\`<#C123>\`), a Slack reference (\`slack:C123\`), or a channel name you already know.`,
    );
  }

  const channelId = parseSlackChannelReferenceId(trimmed);
  if (channelId) {
    return { channelId };
  }

  const known = await app.stores.threads.findSlackDestinationByName({
    teamId: input.teamId,
    channelName: trimmed,
  });
  const knownChannelId = known
    ? parseSlackChannelId(known.channelId)
    : undefined;
  if (known && knownChannelId) {
    return {
      channelId: knownChannelId,
      ...(known.channelName ? { channelName: known.channelName } : undefined),
    };
  }

  throw new ToolInputError(
    `Unknown \`${input.field}\` \`${trimmed}\`. Use a channel id (\`C123\`), a Slack mention (\`<#C123>\`), a link, or a channel name you already saw in this workspace. Plain names are not scanned from Slack.`,
  );
}

export async function resolveOptionalSlackChannelRef(
  app: Pick<ThreadsContext, "stores">,
  input: {
    field?: string;
    value?: string | undefined;
    defaultChannelId?: SlackChannelId;
    teamId: SlackTeamId;
  },
): Promise<ResolvedSlackChannelTarget> {
  if (input.value !== undefined) {
    return resolveSlackChannelRef(app, {
      field: input.field ?? "channel_id",
      value: input.value,
      teamId: input.teamId,
    });
  }

  if (input.defaultChannelId) {
    return {
      channelId: input.defaultChannelId,
    };
  }

  throw new ToolInputError(
    "Provide `channel_id`, or use this tool in an active Slack channel context.",
  );
}
