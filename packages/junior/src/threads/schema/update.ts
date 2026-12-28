import * as z from "zod";
import { spaceRefSchema } from "@/threads/schema/space-ref";
import { THREAD_TITLE_MAX_LENGTH, threadTitleSchema } from "./title";

export const updateThreadBodySchema = z
  .object({
    title: threadTitleSchema
      .optional()
      .describe(
        `New title for everyone in the conversation, up to ${THREAD_TITLE_MAX_LENGTH} characters. Later turns keep it. The Slack thread does not change.`,
      ),
    spaceId: z
      .string()
      .uuid()
      .nullable()
      .optional()
      .describe(
        "ID of the Space to put the top-level conversation in, or null to take it out of its Space. You must be a member of the Space that it joins and of the Space that it leaves. Only a public conversation joins a Space. Its child conversations move with it.",
      ),
    deliveryPaused: z
      .boolean()
      .optional()
      .describe(
        "true pauses the Slack replies of a conversation that has a Slack thread. false resumes them.",
      ),
  })
  .strict()
  .refine(
    (body) =>
      body.title !== undefined ||
      body.spaceId !== undefined ||
      body.deliveryPaused !== undefined,
    "Set at least one of title, spaceId, or deliveryPaused.",
  );

export const updateThreadResponseSchema = z
  .object({
    title: z.string().min(1).optional(),
    space: spaceRefSchema.nullable().optional(),
    deliveryPaused: z.boolean().optional(),
  })
  .strict();

export type UpdateThreadBody = z.infer<typeof updateThreadBodySchema>;
export type UpdateThreadResponse = z.infer<typeof updateThreadResponseSchema>;
