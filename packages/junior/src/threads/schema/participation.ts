import * as z from "zod";

/**
 * The root after the viewer joined it. Join does not restore an archived
 * root, so `archivedAt` stays as it was.
 */
export const threadJoinResponseSchema = z
  .object({
    archivedAt: z
      .string()
      .datetime()
      .nullable()
      .describe("Set when the conversation is archived."),
  })
  .strict();

/**
 * The root after the viewer left it. `archivedAt` is set when the viewer
 * was the last joined Participant, so leaving archived it for everyone.
 */
export const threadLeaveResponseSchema = z
  .object({
    archivedAt: z
      .string()
      .datetime()
      .nullable()
      .describe("Set when the conversation is archived for everyone."),
  })
  .strict();

/** Invite one User, by the id that user search returns, to a Conversation. */
export const threadInviteBodySchema = z
  .object({ userId: z.string().min(1).max(64) })
  .strict();

/** `added` is false when the person was already a Participant. */
export const threadInviteResponseSchema = z
  .object({ added: z.boolean() })
  .strict();

export type ThreadInviteBody = z.infer<typeof threadInviteBodySchema>;
export type ThreadInviteResponse = z.infer<typeof threadInviteResponseSchema>;
export type ThreadLeaveResponse = z.infer<typeof threadLeaveResponseSchema>;
export type ThreadJoinResponse = z.infer<typeof threadJoinResponseSchema>;
