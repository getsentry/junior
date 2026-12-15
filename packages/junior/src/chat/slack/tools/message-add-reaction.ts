import { addReactionToMessage } from "@/chat/slack/outbound";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  ADD_REACTION_DESCRIPTION,
  REACTIONS_TOOL_SOURCE,
  addReaction,
  addReactionInputSchema,
  addReactionResultSchema,
  type ReactionDelivery,
  type ReactionTarget,
} from "@/chat/tool-support/add-reaction";
import type { SlackPostTarget } from "@/chat/slack/tool-support/context";
import type { ToolState } from "@/chat/tool-support/types";
import { isThreadDeliveryPaused } from "@/threads/delivery-pause";
import type { AppContext } from "@/app/context-types";

/** @runBuilt addReaction */
export function createSlackMessageAddReactionTool(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  context: SlackPostTarget,
  state: ToolState,
  target?: ReactionTarget,
) {
  const channelId = context.messageChannelId;
  const messageTs = context.messageTs;
  const delivery: ReactionDelivery = {
    key: `${channelId ?? ""}:${messageTs ?? ""}`,
    async send(emoji) {
      if (!channelId || !messageTs) {
        throw new ToolInputError(
          "No active Slack message is available for reactions. No change to the call can fix this in this Turn.",
        );
      }
      if (target && (await isThreadDeliveryPaused(app, target.conversationId)))
        return;
      await addReactionToMessage(app, {
        channelId,
        timestamp: messageTs,
        emoji,
      });
    },
  };
  return zodTool({
    exposure: "deferred",
    source: REACTIONS_TOOL_SOURCE,
    approvalMode: "approve",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description: ADD_REACTION_DESCRIPTION,
    inputSchema: addReactionInputSchema,
    outputSchema: addReactionResultSchema,
    execute: (input, options) =>
      addReaction(app, input, options, state, { delivery, target }),
  });
}
