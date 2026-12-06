import { HTTPException } from "hono/http-exception";
import * as z from "zod";
import { setConversationSpaceRootForViewer } from "@/api/conversations/space";
import { SPACE_NAME_MAX_CHARS, spaceNameSchema } from "@/api/schema/space";
import { SPACES_TOOL_SOURCE } from "@/chat/spaces/tool-source";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

export const setConversationSpaceRootToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: SPACES_TOOL_SOURCE,
  executionMode: "sequential",
  annotations: {
    // Turning a Space back deletes its instructions and configuration.
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  // A Space is in this organization, so the change shows only to its people.
  guardian: ({ conversation_id }) => ({
    target: {
      ref: `Space of ${conversation_id ?? "this Conversation"}`,
      audience: "internal",
    },
  }),
  approvalMode: "review",
  description:
    "Make a top-level conversation that is in no Space the root of a new Space, or turn a Space's root back into a plain conversation, when the person asks for it. A new Space keeps the conversation's visibility, and its participants become the Space's members. Turning a Space back deletes its instructions and configuration, and keeps the conversation and its child conversations. Returns the conversation's Space after the change.",
  inputSchema: z
    .object({
      conversation_id: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          "The top-level conversation to change. Omit it for this conversation.",
        ),
      space_root: z
        .boolean()
        .describe(
          "true makes the conversation the root of a new Space. false turns its Space back into a plain conversation.",
        ),
      name: spaceNameSchema
        .optional()
        .describe(
          `Name of the new Space, up to ${SPACE_NAME_MAX_CHARS} characters. Omit it to use the conversation's title. Only when space_root is true.`,
        ),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    conversation_id: z.string(),
    space: z
      .object({ id: z.string(), name: z.string() })
      .nullable()
      .describe("The conversation's Space now, or null when it has none."),
  }),
});

/**
 * Build the tool that makes a root Conversation a Space, or turns a Space
 * back, for the person who started the Turn. The registry offers it only to
 * a person's Turn. The actor comes from the runtime, and the change uses the
 * same checks as the API: `api/conversations/space.ts`.
 */
export function createSetConversationSpaceRootTool(
  context: Pick<
    ToolRuntimeContext,
    "app" | "conversationId" | "resolveActorIdentity"
  >,
) {
  return zodTool({
    ...setConversationSpaceRootToolDefinition,
    async execute(input) {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they cannot change a Space. No change to the call can fix this.",
        );
      }
      const conversationId = input.conversation_id ?? context.conversationId;
      try {
        const result = await setConversationSpaceRootForViewer(
          context.app,
          user,
          conversationId,
          {
            spaceRoot: input.space_root,
            ...(input.name ? { name: input.name } : undefined),
          },
        );
        return { conversation_id: conversationId, space: result.space };
      } catch (error) {
        // The checks speak to the person: a 404, a missing membership, or a
        // conversation that cannot change.
        if (error instanceof HTTPException && error.status < 500) {
          throw new ToolInputError(error.message);
        }
        throw error;
      }
    },
  });
}
