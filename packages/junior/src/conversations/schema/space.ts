import * as z from "zod";
import {
  SPACE_NAME_MAX_CHARS,
  spaceNameSchema,
  spaceRefSchema,
} from "@/api/schema/space";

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

/** Body of `PUT /api/conversations/:conversationId/space-root`. */
export const setConversationSpaceRootBodySchema = z
  .object({
    spaceRoot: z
      .boolean()
      .describe(
        "true makes the conversation the root of a new Space. false turns its Space back into a plain conversation.",
      ),
    name: spaceNameSchema
      .optional()
      .describe(
        `Name of the new Space, up to ${SPACE_NAME_MAX_CHARS} characters. Only with spaceRoot true. Defaults to the conversation's title.`,
      ),
  })
  .strict();

export type SetConversationSpaceBody = z.infer<
  typeof setConversationSpaceBodySchema
>;
export type SetConversationSpaceResponse = z.infer<
  typeof setConversationSpaceResponseSchema
>;
export type SetConversationSpaceRootBody = z.infer<
  typeof setConversationSpaceRootBodySchema
>;
