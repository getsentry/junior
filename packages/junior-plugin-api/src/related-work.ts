import * as z from "zod";

export const relatedCodeChangeSchema = z.object({
  ref: z.string(),
  title: z.string().optional(),
  url: z.string().optional(),
});

export const relatedWorkThreadSchema = z.object({
  conversation_id: z.string(),
  title: z.string().optional(),
  status: z.string(),
  url: z.string().optional(),
  root_conversation_id: z.string().optional(),
  root_title: z.string().optional(),
  root_url: z.string().optional(),
  participants: z.string().optional(),
  updated_at: z.string(),
  summary: z.string().optional(),
  code_changes: z.array(relatedCodeChangeSchema),
});

export type RelatedWorkThread = z.output<typeof relatedWorkThreadSchema>;
