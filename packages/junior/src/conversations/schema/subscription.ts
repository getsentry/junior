import * as z from "zod";

/**
 * The root after the viewer joined it. Join does not restore an archived
 * root, so `archivedAt` stays as it was.
 */
export const conversationJoinResponseSchema = z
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
 * was the last subscriber, so leaving archived it for everyone.
 */
export const conversationLeaveResponseSchema = z
  .object({
    archivedAt: z
      .string()
      .datetime()
      .nullable()
      .describe("Set when the conversation is archived for everyone."),
  })
  .strict();

/** Invite one User, by the id that user search returns, to a Conversation. */
export const conversationInviteBodySchema = z
  .object({ userId: z.string().min(1).max(64) })
  .strict();

/** `added` is false when the person was already a Participant. */
export const conversationInviteResponseSchema = z
  .object({ added: z.boolean() })
  .strict();

export type ConversationInviteBody = z.infer<
  typeof conversationInviteBodySchema
>;
export type ConversationInviteResponse = z.infer<
  typeof conversationInviteResponseSchema
>;
export type ConversationLeaveResponse = z.infer<
  typeof conversationLeaveResponseSchema
>;
export type ConversationJoinResponse = z.infer<
  typeof conversationJoinResponseSchema
>;

/** The person's subscription after a Join or Leave in their feed. */
export type ConversationSubscriptionResponse = {
  archivedAt: string | null;
  subscribed: boolean;
};
