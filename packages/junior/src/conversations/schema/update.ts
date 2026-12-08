import * as z from "zod";
import {
  SPACE_NAME_MAX_CHARS,
  spaceNameSchema,
  spaceRefSchema,
} from "@/spaces/schema/space";
import {
  CONVERSATION_TITLE_MAX_LENGTH,
  conversationTitleSchema,
} from "./title";

/**
 * The fields of one Conversation that a participant changes. Each field is
 * optional, and the request sets at least one. `spaceId` and `spaceRoot`
 * both change the Space, so a request sets only one of them.
 */
export const updateConversationBodySchema = z
  .object({
    title: conversationTitleSchema
      .optional()
      .describe(
        `New title for everyone in the conversation, up to ${CONVERSATION_TITLE_MAX_LENGTH} characters. Later turns keep it. The Slack thread does not change.`,
      ),
    spaceId: z
      .string()
      .uuid()
      .nullable()
      .optional()
      .describe(
        "ID of the Space to put the top-level conversation in, or null to take it out of its Space. You must be a member of the Space that it joins and of the Space that it leaves. Only a public conversation joins a Space. Its child conversations move with it.",
      ),
    spaceRoot: z
      .boolean()
      .optional()
      .describe(
        "true makes a top-level conversation that is in no Space the root of a new Space. The new Space keeps the conversation's visibility, and its participants become the members. false turns a Space's root back into a plain conversation and deletes the Space's instructions and configuration. The conversation and its child conversations stay.",
      ),
    spaceName: spaceNameSchema
      .optional()
      .describe(
        `Name of the new Space, up to ${SPACE_NAME_MAX_CHARS} characters. It also becomes the conversation's title. Only with spaceRoot true, and not with title. Defaults to the conversation's title.`,
      ),
    deliveryPaused: z
      .boolean()
      .optional()
      .describe(
        "true pauses the Slack replies of a conversation that has a Slack thread. false resumes them.",
      ),
  })
  .strict()
  // Refuse a body that changes nothing, or changes the Space two ways.
  .superRefine((body, ctx) => {
    if (
      body.title === undefined &&
      body.spaceId === undefined &&
      body.spaceRoot === undefined &&
      body.deliveryPaused === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Set at least one of title, spaceId, spaceRoot, or deliveryPaused.",
      });
    }
    if (body.spaceId !== undefined && body.spaceRoot !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Set spaceId or spaceRoot, not both.",
        path: ["spaceRoot"],
      });
    }
    if (body.spaceName !== undefined && body.title !== undefined) {
      ctx.addIssue({
        code: "custom",
        message:
          "Set title or spaceName, not both. A new Space's name is also the conversation's title.",
        path: ["spaceName"],
      });
    }
    if (body.spaceName !== undefined && body.spaceRoot !== true) {
      ctx.addIssue({
        code: "custom",
        message: "spaceName is only for a new Space, with spaceRoot true.",
        path: ["spaceName"],
      });
    }
  });

/** The changed fields after the update. A field that was not set is absent. */
export const updateConversationResponseSchema = z
  .object({
    title: z.string().min(1).optional(),
    space: spaceRefSchema.nullable().optional(),
    deliveryPaused: z.boolean().optional(),
  })
  .strict();

export type UpdateConversationBody = z.infer<
  typeof updateConversationBodySchema
>;
export type UpdateConversationResponse = z.infer<
  typeof updateConversationResponseSchema
>;
