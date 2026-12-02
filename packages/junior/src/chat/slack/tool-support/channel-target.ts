import type { AppContext } from "@/app/context-types";
import {
  parseSlackChannelId,
  parseSlackChannelReferenceId,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack/ids";
import * as z from "zod";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export interface ResolvedSlackChannelTarget {
  channelId: SlackChannelId;
  channelName?: string;
}

// Slack channel names max out at 80 chars. Mentions add `<#id|…>` markup around
// that name, so the model-facing param must clear bare-name length.
const SLACK_CHANNEL_REF_MAX_LENGTH = 160;

/** Model-facing Slack channel id or known channel name parameter. */
export const slackChannelRefParam = z
  .string()
  .trim()
  .min(1)
  .max(SLACK_CHANNEL_REF_MAX_LENGTH)
  .describe(
    "Slack channel id (`C123`), mention (`<#C123>` / `<#C123|name>`), Slack reference (`slack:C123`), or a channel name you already know in this workspace.",
  );

/**
 * Resolve a channel reference from a tool param value.
 *
 * Prefer id-bearing forms. Plain names may match one known destination already
 * stored for this workspace. Do not scan Slack's public channel list.
 */
export async function resolveSlackChannelRef(
  app: Pick<AppContext, "stores">,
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

  const known = await app.stores.conversations.findSlackDestinationByName({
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

/**
 * Resolve an optional channel reference, falling back to the active channel.
 */
export async function resolveOptionalSlackChannelRef(
  app: Pick<AppContext, "stores">,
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
