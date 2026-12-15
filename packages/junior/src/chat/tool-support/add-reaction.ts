import type { AppContext } from "@/app/context-types";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { normalizeSlackEmojiName } from "@/chat/slack/emoji";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolState } from "@/chat/tool-support/types";
import * as z from "zod";

export const REACTIONS_TOOL_SOURCE = {
  id: "reactions",
  description: "React with an emoji to the person's message.",
} as const;

export const ADD_REACTION_DESCRIPTION = `Add an emoji reaction to the person's message that started this Turn. The person sees the reaction on their message. When the reaction is the whole reply, do not report it in text: end the Turn with \`${NO_REPLY_TOOL_NAME}\`.`;

export const addReactionInputSchema = z.object({
  emoji: z
    .string()
    .min(1)
    .max(64)
    .describe(
      "Emoji alias name to react with (for example `thumbsup`, `white_check_mark`, or `thumbsup::skin-tone-6`). Optional surrounding colons are allowed.",
    ),
});

export const addReactionResultSchema = juniorToolOutputSchema.extend({
  emoji: z.string().min(1),
  deduplicated: z.boolean().optional(),
});

export type ReactionTarget = {
  conversationId: string;
  messageId: string;
};

export type ReactionDelivery = {
  key: string;
  send: (emoji: string) => Promise<void>;
};

export async function addReaction(
  app: Pick<AppContext, "stores">,
  { emoji }: z.output<typeof addReactionInputSchema>,
  options: { toolCallId?: string | undefined },
  state: ToolState,
  output: {
    delivery?: ReactionDelivery | undefined;
    target?: ReactionTarget | undefined;
  },
): Promise<z.output<typeof addReactionResultSchema>> {
  const { delivery, target } = output;
  const normalized = normalizeSlackEmojiName(emoji);
  if (!normalized) {
    throw new ToolInputError(
      "Emoji must be a valid emoji alias name (for example `thumbsup` or `thumbsup::skin-tone-6`).",
    );
  }
  const operationKey = createOperationKey("addReaction", {
    delivery: delivery?.key,
    emoji: normalized,
    message_id: target?.messageId,
  });
  if (state.getOperationResult(operationKey)) {
    return { emoji: normalized, deduplicated: true };
  }
  await delivery?.send(normalized);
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
  await state.setOperationResult(operationKey, { emoji: normalized });
  return { emoji: normalized };
}
