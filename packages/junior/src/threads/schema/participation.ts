import * as z from "zod";

export const threadJoinResponseSchema = z
  .object({
    archivedAt: z
      .string()
      .datetime()
      .nullable()
      .describe("Set when the conversation is archived."),
  })
  .strict();

export const threadLeaveResponseSchema = z
  .object({
    archivedAt: z
      .string()
      .datetime()
      .nullable()
      .describe("Set when the conversation is archived for everyone."),
  })
  .strict();

export const threadInviteBodySchema = z
  .object({ userId: z.string().min(1).max(64) })
  .strict();

export const threadInviteResponseSchema = z
  .object({ added: z.boolean() })
  .strict();

export type ThreadInviteBody = z.infer<typeof threadInviteBodySchema>;
export type ThreadInviteResponse = z.infer<typeof threadInviteResponseSchema>;
export type ThreadLeaveResponse = z.infer<typeof threadLeaveResponseSchema>;
export type ThreadJoinResponse = z.infer<typeof threadJoinResponseSchema>;
