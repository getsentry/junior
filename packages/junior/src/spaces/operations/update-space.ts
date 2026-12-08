import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { getDashboardSpaceLink } from "@/chat/dashboard-link";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { throwApiError } from "@/api/http";
import { requireMemberSpace, requireSpace, spaceReport } from "../access";
import { readConversationSpace } from "../configuration";
import {
  SPACE_INSTRUCTIONS_MAX_CHARS,
  SPACE_NAME_MAX_CHARS,
  spaceIdFields,
  spaceNameSchema,
  spaceSchema,
  updateSpaceBodySchema,
} from "../schema/space";
import { updateSpace } from "../store";
import { SPACES_TOOL_SOURCE } from "../tool-source";

/** Change the name or instructions of a Space that the viewer joined. */
export const updateSpaceOperation = defineOperation({
  name: "updateSpace",
  description:
    "Change the name or instructions of a space that you are a member of.",
  input: updateSpaceBodySchema.safeExtend(spaceIdFields),
  output: spaceSchema,
  annotations: writeAnnotations,
  run: async (viewer, { spaceId, visibility, ...changes }, { app }) => {
    // A Space keeps the visibility it was created with. A different
    // audience needs a new Space.
    if (visibility !== undefined) {
      throwApiError(
        400,
        "A Space's visibility is set when it is created. Create a new Space for a different audience.",
      );
    }
    await requireMemberSpace(app, viewer.id, spaceId);
    await updateSpace(app, spaceId, changes);
    return spaceReport(await requireSpace(app, viewer.id, spaceId));
  },
  api: { method: "PATCH", path: "/api/spaces/:spaceId" },
  mcp: { title: "Update space", scope: "conversations:manage" },
  agent: {
    exposure: "deferred",
    source: SPACES_TOOL_SOURCE,
    approvalMode: "review",
    executionMode: "sequential",
    description:
      "Rename the Space that this conversation is in, or change the instructions that every conversation in it follows, when the person asks for it. The person must be a member. The Space keeps its ID, so its links keep working. Returns the Space after the change.",
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they cannot change a Space. No change to the call can fix this.",
        );
      }
      return user;
    },
    // The tool changes only this Conversation's Space, so no Space's data
    // reaches a Conversation outside it (`policies/conversation-access.md`).
    input: {
      schema: z
        .object({
          name: spaceNameSchema
            .optional()
            .describe(
              `New name of the Space, up to ${SPACE_NAME_MAX_CHARS} characters. Omit it to keep the name.`,
            ),
          instructions: z
            .string()
            .trim()
            .max(SPACE_INSTRUCTIONS_MAX_CHARS)
            .nullable()
            .optional()
            .describe(
              `New instructions for the Space, up to ${SPACE_INSTRUCTIONS_MAX_CHARS} characters. null or an empty string removes them. Omit it to keep them.`,
            ),
        })
        .strict()
        .refine(
          (input) =>
            input.name !== undefined || input.instructions !== undefined,
          "Change the name or the instructions.",
        ),
      toInput: async (changes, context) => {
        // A move earlier in the Turn can change the Space, so read it now.
        const space = await readConversationSpace(
          context.app,
          context.conversationId,
        );
        if (!space) {
          throw new ToolInputError(
            "This conversation is in no Space. No change to the call can fix this.",
          );
        }
        return { ...changes, spaceId: space.id };
      },
    },
    output: {
      schema: z
        .object({
          id: z.string(),
          name: z.string(),
          instructions: z.string().nullable(),
          url: z.string().url().optional().describe("Link to the Space."),
        })
        .strict(),
      toOutput: ({ id, name, instructions }, context) => {
        const url = getDashboardSpaceLink(context.app, id);
        return { id, name, instructions, ...(url ? { url } : undefined) };
      },
    },
    // A Space is in this organization, so the change shows only to its people.
    guardian: () => ({
      target: { ref: "Space of this Conversation", audience: "internal" },
    }),
  },
});
