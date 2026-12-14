import * as z from "zod";

export const legacyWebMailboxMetadataSchema = z
  .object({
    authorEmail: z.string().email(),
    authorFullName: z.string().min(1).optional(),
    authorUserId: z.string().min(1),
    authorUserName: z.string().min(1).optional(),
    kind: z.literal("api_turn"),
    messageId: z.string().min(1),
  })
  .strict();

export type LegacyWebMailboxMetadata = z.output<
  typeof legacyWebMailboxMetadataSchema
>;
