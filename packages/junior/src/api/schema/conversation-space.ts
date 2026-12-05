import * as z from "zod";
import { spaceRefSchema } from "./space";

/** Body of `PUT /api/conversations/:conversationId/space`. */
export const setConversationSpaceBodySchema = z
  .object({
    spaceId: z
      .string()
      .uuid()
      .nullable()
      .describe(
        "ID of the Space to put the conversation in, or null to take it out of its Space.",
      ),
  })
  .strict();

export const setConversationSpaceResponseSchema = z
  .object({ space: spaceRefSchema.nullable() })
  .strict();

export type SetConversationSpaceBody = z.infer<
  typeof setConversationSpaceBodySchema
>;
export type SetConversationSpaceResponse = z.infer<
  typeof setConversationSpaceResponseSchema
>;
