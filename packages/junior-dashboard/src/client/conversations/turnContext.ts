import * as z from "zod";

import type { TranscriptViewTurnContext } from "../types";

/** Dashboard parser for the first persisted memory recall context version. */
export const memoryRecallContentSchema = z
  .object({
    memories: z.array(
      z
        .object({
          id: z.string(),
          content: z.string(),
          observedAtMs: z.number(),
          scope: z.enum(["personal", "conversation"]),
          kind: z.enum(["preference", "procedure", "knowledge"]),
        })
        .strict(),
    ),
  })
  .strict();

export type MemoryRecallContent = z.output<typeof memoryRecallContentSchema>;

/** Parse the first native memory recall context version. */
export function memoryRecallContent(context: TranscriptViewTurnContext) {
  if (
    context.pluginName !== "memory" ||
    context.kind !== "recall" ||
    context.version !== 1
  ) {
    return undefined;
  }
  const parsed = memoryRecallContentSchema.safeParse(context.content);
  return parsed.success ? parsed.data : undefined;
}

const userCustomizationContentSchema = z.object({ text: z.string() }).strict();

/** Parse the saved user customization that the runtime added to one Turn. */
export function userCustomizationContent(context: TranscriptViewTurnContext) {
  if (
    context.pluginName !== "junior" ||
    context.kind !== "user_customization" ||
    context.version !== 1
  ) {
    return undefined;
  }
  const parsed = userCustomizationContentSchema.safeParse(context.content);
  return parsed.success ? parsed.data : undefined;
}

// Matches the core `related_conversations` v1 schema, which may add fields.
const relatedConversationsContentSchema = z.object({
  conversations: z.array(
    z.object({
      conversationId: z.string(),
      participants: z
        .object({ names: z.array(z.string()), others: z.number() })
        .optional(),
      root: z.object({ title: z.string().optional() }).optional(),
      status: z.string(),
      summary: z.string().optional(),
      title: z.string().optional(),
      updatedAtMs: z.number(),
    }),
  ),
});

export type RelatedConversationsContent = z.output<
  typeof relatedConversationsContentSchema
>;

/** Parse the open Conversations that a first request may repeat. */
export function relatedConversationsContent(
  context: TranscriptViewTurnContext,
) {
  if (
    context.pluginName !== "related-conversations" ||
    context.kind !== "related_conversations" ||
    context.version !== 1
  ) {
    return undefined;
  }
  const parsed = relatedConversationsContentSchema.safeParse(context.content);
  return parsed.success ? parsed.data : undefined;
}
