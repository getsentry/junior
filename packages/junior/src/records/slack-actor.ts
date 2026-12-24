import * as z from "zod";

const exactStoredStringSchema = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());

export const storedSlackActorSchema = z
  .object({
    email: exactStoredStringSchema.optional(),
    fullName: exactStoredStringSchema.optional(),
    platform: z.literal("slack").optional(),
    slackUserId: exactStoredStringSchema.optional(),
    slackUserName: exactStoredStringSchema.optional(),
    teamId: exactStoredStringSchema.optional(),
  })
  .strict();

export type StoredSlackActor = z.output<typeof storedSlackActorSchema>;
