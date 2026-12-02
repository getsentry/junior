import type { AppContext } from "@/app/context-types";
import { joinPublicChannel } from "@/chat/slack/channel";
import { slackChannelTarget } from "@/chat/slack/channel-audience";
import { SlackActionError } from "@/chat/slack/client";
import { checkSlackChannelReadAccess } from "@/chat/slack/tool-support/channel-access";
import {
  resolveSlackChannelRef,
  slackChannelRefParam,
} from "@/chat/slack/tool-support/channel-target";
import type { SlackToolContext } from "@/chat/slack/tool-support/context";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";

export const slackChannelJoinToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: SLACK_TOOL_SOURCE,
  description: "Join a public Slack channel.",
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  approvalMode: "review",
  inputSchema: z.object({
    channel_id: slackChannelRefParam,
  }),
  outputSchema: juniorToolOutputSchema,
});

/** Create a tool that joins one public Slack channel. */
export function createSlackChannelJoinTool(
  app: Pick<AppContext, "config" | "stores">,
  context: SlackToolContext,
) {
  return zodTool({
    ...slackChannelJoinToolDefinition,
    // The channel's audience. A channel that does not resolve is `world`.
    guardian: async ({ channel_id }) => {
      const channelId = await resolveSlackChannelRef(app, {
        field: "channel_id",
        value: channel_id,
        teamId: context.teamId,
      }).then(
        (target) => target.channelId,
        () => undefined,
      );
      return {
        target: channelId
          ? await slackChannelTarget(app, channelId)
          : { ref: `Slack channel ${channel_id}`, audience: "world" },
      };
    },
    execute: async ({ channel_id }) => {
      const target = await resolveSlackChannelRef(app, {
        field: "channel_id",
        value: channel_id,
        teamId: context.teamId,
      });

      const access = await checkSlackChannelReadAccess(app, {
        currentChannelIds: [
          context.destinationChannelId,
          context.locationChannelId,
        ],
        targetChannelId: target.channelId,
        teamId: context.teamId,
      });
      if (!access.allowed) {
        throw new ToolInputError(access.error);
      }
      if (access.isMember === true) {
        return {
          channel_id: target.channelId,
          ...(access.channelName || target.channelName
            ? { channel_name: access.channelName ?? target.channelName }
            : undefined),
          joined: false,
          already_member: true,
        };
      }

      try {
        await joinPublicChannel(app, target.channelId);
      } catch (error) {
        if (error instanceof SlackActionError) {
          if (error.code === "missing_scope") {
            throw new ToolInputError(
              "Cannot join this public Slack channel because this installation is missing the `channels:join` scope. No change to the call can fix this; ask someone to add the bot to the channel.",
              { cause: error },
            );
          }
          throw new ToolInputError(
            "Could not join this public Slack channel. Confirm it is public and retry, or ask an admin to add the bot.",
            { cause: error },
          );
        }
        throw error;
      }

      return {
        channel_id: target.channelId,
        ...(access.channelName || target.channelName
          ? { channel_name: access.channelName ?? target.channelName }
          : undefined),
        joined: true,
        already_member: false,
      };
    },
  });
}
