import type { ThreadsContext } from "@/threads/context";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { normalizeEmojiName } from "@/chat/emoji";
import type {
  ReactionRenderer,
  ReactionTarget,
} from "@/chat/tool-support/reactions";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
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
});

/** @runBuilt addReaction */
export function createAddReactionTool(
  app: Pick<ThreadsContext, "stores">,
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
    execute: async ({ emoji }) => {
      const normalized = normalizeEmojiName(emoji);
      if (!normalized) {
        throw new ToolInputError(
          "Emoji must be a valid emoji alias name (for example `thumbsup` or `thumbsup::skin-tone-6`).",
        );
      }
      const shown = renderer ? await renderer(normalized) : false;
      if (!target) {
        if (!shown) {
          throw new ToolInputError(
            "This Thread is detached from Slack, and this Turn has no stored message to react to. No change to the call can fix this in this Turn.",
          );
        }
        return { emoji: normalized };
      }
      await app.stores.events.append(target.threadId, [
        {
          idempotencyKey: `reaction_added:${target.messageId}:${normalized}`,
          data: {
            type: "reaction_added",
            messageId: target.messageId,
            emoji: normalized,
          },
          createdAtMs: Date.now(),
        },
      ]);
      return { emoji: normalized };
    },
  });
}
