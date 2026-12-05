import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { normalizeSlackEmojiName } from "@/chat/slack/emoji";
import { addReactionToMessage } from "@/chat/slack/outbound";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import type { SlackToolContext } from "@/chat/slack/tool-support/context";
import type { ToolState } from "@/chat/tool-support/types";
import { SLACK_TOOL_SOURCE } from "@/chat/slack/tool-support/tool-source";
import type { AppContext } from "@/app/context-types";

/**
 * Create the tool that reacts to the current inbound Slack message.
 *
 * @runBuilt addReaction
 */
export function createSlackMessageAddReactionTool(
  app: Pick<AppContext, "config">,
  context: SlackToolContext,
  state: ToolState,
) {
  return zodTool({
    exposure: "deferred",
    source: SLACK_TOOL_SOURCE,
    approvalMode: "approve",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    // The system prompt owns the no-reply protocol. This names when a
    // reaction is the whole reply, as `askUserQuestion` does for its card.
    description: `Add an emoji reaction to the current inbound Slack message. The person sees the reaction on their message. When the reaction is the whole reply, do not report it in text: end the Turn with \`${NO_REPLY_TOOL_NAME}\`.`,
    inputSchema: z.object({
      emoji: z
        .string()
        .min(1)
        .max(64)
        .describe(
          "Slack emoji alias name to react with (for example `thumbsup`, `white_check_mark`, or `thumbsup::skin-tone-6`). Optional surrounding colons are allowed.",
        ),
    }),
    outputSchema: juniorToolOutputSchema,
    execute: async ({ emoji }) => {
      const targetChannelId = context.messageChannelId;
      const targetMessageTs = context.messageTs;
      if (!targetChannelId || !targetMessageTs) {
        throw new ToolInputError(
          "No active Slack message is available for reactions. No change to the call can fix this in this Turn.",
        );
      }
      const normalizedEmoji = normalizeSlackEmojiName(emoji);
      if (!normalizedEmoji) {
        throw new ToolInputError(
          "Emoji must be a valid Slack emoji alias name (for example `thumbsup` or `thumbsup::skin-tone-6`).",
        );
      }

      const operationKey = createOperationKey("addReaction", {
        channel_id: targetChannelId,
        message_ts: targetMessageTs,
        emoji: normalizedEmoji,
      });
      const cached = state.getOperationResult<{
        channel_id: string;
        message_ts: string;
        emoji: string;
      }>(operationKey);
      if (cached) {
        return {
          ...cached,
          deduplicated: true,
        };
      }

      await addReactionToMessage(app, {
        channelId: targetChannelId,
        timestamp: targetMessageTs,
        emoji: normalizedEmoji,
      });
      const response = {
        channel_id: targetChannelId,
        message_ts: targetMessageTs,
        emoji: normalizedEmoji,
      };
      await state.setOperationResult(operationKey, response);
      return response;
    },
  });
}
