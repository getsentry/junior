import type { AppContext } from "@/app/context-types";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { normalizeSlackEmojiName } from "@/chat/slack/emoji";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import type {
  ReactionRenderer,
  ReactionTarget,
} from "@/chat/tool-support/reactions";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolState } from "@/chat/tool-support/types";
import { zodTool } from "@/chat/tool-support/zod-tool";
import * as z from "zod";

const addReactionInputSchema = z.object({
  emoji: z
    .string()
    .min(1)
    .max(64)
    .describe(
      "Emoji alias name to react with (for example `thumbsup`, `white_check_mark`, or `thumbsup::skin-tone-6`). Optional surrounding colons are allowed.",
    ),
});

const addReactionResultSchema = juniorToolOutputSchema.extend({
  emoji: z.string().min(1),
  deduplicated: z.boolean().optional(),
});

/** @runBuilt addReaction */
export function createAddReactionTool(
  app: Pick<AppContext, "stores">,
  state: ToolState,
  target: ReactionTarget | undefined,
  renderer?: ReactionRenderer,
) {
  return zodTool({
    exposure: "deferred",
    source: {
      id: "reactions",
      description: "React with an emoji to the person's message.",
    },
    approvalMode: "approve",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description: `Add an emoji reaction to the person's message that started this Turn. The person sees the reaction on their message. When the reaction is the whole reply, do not report it in text: end the Turn with \`${NO_REPLY_TOOL_NAME}\`.`,
    inputSchema: addReactionInputSchema,
    outputSchema: addReactionResultSchema,
    execute: async ({ emoji }, options) => {
      const normalized = normalizeSlackEmojiName(emoji);
      if (!normalized) {
        throw new ToolInputError(
          "Emoji must be a valid emoji alias name (for example `thumbsup` or `thumbsup::skin-tone-6`).",
        );
      }
      const operationKey = createOperationKey("addReaction", {
        emoji: normalized,
        message_id: target?.messageId,
        renderer: renderer?.key,
      });
      if (state.getOperationResult(operationKey)) {
        return { emoji: normalized, deduplicated: true };
      }
      if (target) {
        await app.stores.events.append(target.conversationId, [
          {
            idempotencyKey: `reaction_added:${target.messageId}:${normalized}`,
            data: {
              type: "reaction_added",
              messageId: target.messageId,
              emoji: normalized,
              ...(options.toolCallId
                ? { toolCallId: options.toolCallId }
                : undefined),
            },
            createdAtMs: Date.now(),
          },
        ]);
      }
      await renderer?.render(normalized);
      await state.setOperationResult(operationKey, { emoji: normalized });
      return { emoji: normalized };
    },
  });
}
