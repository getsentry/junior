import * as z from "zod";

import type { TranscriptViewTurnContext } from "../types";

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

const relatedThreadsContentSchema = z.object({
  conversations: z.array(
    z.object({
      threadId: z.string(),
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

export type RelatedThreadsContent = z.output<
  typeof relatedThreadsContentSchema
>;

export function relatedThreadsContent(context: TranscriptViewTurnContext) {
  if (
    context.pluginName !== "related-conversations" ||
    context.kind !== "related_conversations" ||
    context.version !== 1
  ) {
    return undefined;
  }
  const parsed = relatedThreadsContentSchema.safeParse(context.content);
  return parsed.success ? parsed.data : undefined;
}
