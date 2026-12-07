import * as z from "zod";

/** The viewer's own settings in one Conversation, each one optional. */
export const participantSettingFields = {
  subscribed: z
    .boolean()
    .optional()
    .describe(
      "false unsubscribes you from a root conversation. It removes the conversation only from your feed and clears your pin. When nobody else is subscribed, it archives the conversation for everyone. true subscribes you again.",
    ),
  pinned: z
    .boolean()
    .optional()
    .describe(
      "true pins a top-level conversation for you, and false unpins it. A pin restores an archived conversation and keeps auto-archive from archiving it.",
    ),
  autoArchive: z
    .boolean()
    .optional()
    .describe(
      "Overrides your auto-archive default for this conversation. true lets auto-archive archive it for everyone after its work is done. false keeps it from auto-archive.",
    ),
  lastReadSeq: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "`seq` of the last message that you read. Your read position only moves forward.",
    ),
};

/**
 * A change to the viewer's own settings. The request sets at least one
 * field. Unsubscribe clears the pin, so a request does not pin and
 * unsubscribe at once.
 */
export const updateConversationParticipantBodySchema = z
  .object(participantSettingFields)
  .strict()
  .superRefine((body, ctx) => {
    if (
      body.subscribed === undefined &&
      body.pinned === undefined &&
      body.autoArchive === undefined &&
      body.lastReadSeq === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Set at least one of subscribed, pinned, autoArchive, or lastReadSeq.",
      });
    }
    if (body.pinned === true && body.subscribed === false) {
      ctx.addIssue({
        code: "custom",
        message: "Unsubscribe clears your pin. Set pinned or unsubscribe.",
        path: ["pinned"],
      });
    }
  });

/** The settings that changed. A field that was not set is absent. */
export const updateConversationParticipantResponseSchema = z
  .object({
    subscribed: z.boolean().optional(),
    archivedAt: z
      .string()
      .datetime()
      .nullable()
      .optional()
      .describe(
        "With subscribed. Set when your unsubscribe archived the conversation for everyone.",
      ),
    pinnedAt: z
      .string()
      .datetime()
      .nullable()
      .optional()
      .describe("With pinned. Null when the conversation is not pinned."),
    autoArchive: z.boolean().optional(),
    lastReadSeq: z.number().int().nonnegative().optional(),
  })
  .strict();

export type UpdateConversationParticipantBody = z.infer<
  typeof updateConversationParticipantBodySchema
>;
export type UpdateConversationParticipantResponse = z.infer<
  typeof updateConversationParticipantResponseSchema
>;
