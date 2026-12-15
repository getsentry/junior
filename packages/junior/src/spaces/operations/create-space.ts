import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { throwApiError } from "@/api/http";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { makeThreadSpaceForViewer } from "@/threads/space";
import { requireSpace, spaceReport } from "../access";
import {
  createSpaceBodySchema,
  SPACE_NAME_MAX_CHARS,
  spaceNameSchema,
  spaceSchema,
} from "../schema/space";
import { createSpace } from "../store";
import { SPACES_TOOL_SOURCE } from "../tool-source";
import { agentSpaceOutput } from "../tool-support";

/**
 * Create a Space with the viewer as its first member: with a new root, or
 * with a top-level Thread that the viewer is in as its root.
 */
export const createSpaceOperation = defineOperation({
  name: "createSpace",
  description:
    "Create a space, with you as its first member. It starts a new conversation as its root, or makes one of your top-level conversations its root.",
  input: createSpaceBodySchema,
  output: spaceSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, body, { app }) => {
    if (body.threadId === undefined) {
      if (body.name === undefined) throwApiError(400, "Name the Space.");
      return spaceReport(
        await createSpace(app, {
          creator: viewer,
          name: body.name,
          instructions: body.instructions ?? null,
          visibility: body.visibility ?? "public",
          kind: body.kind ?? "thread",
        }),
      );
    }
    const spaceId = await makeThreadSpaceForViewer(app, viewer, body.threadId, {
      name: body.name,
      instructions: body.instructions,
    });
    return spaceReport(await requireSpace(app, viewer.id, spaceId));
  },
  api: { method: "POST", path: "/api/spaces", status: 201 },
  mcp: { title: "Create space", scope: "conversations:manage" },
  agent: {
    exposure: "deferred",
    source: SPACES_TOOL_SOURCE,
    approvalMode: "review",
    description:
      "Make a top-level conversation that is in no Space the root of a new Space, when the person asks for it. The Space keeps the conversation's visibility, and its participants become the members. Returns the Space.",
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they cannot make a Space. No change to the call can fix this.",
        );
      }
      return user;
    },
    input: {
      schema: z
        .object({
          thread_id: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              "The top-level conversation to make the root. Omit it for this conversation.",
            ),
          name: spaceNameSchema
            .optional()
            .describe(
              `Name of the Space, up to ${SPACE_NAME_MAX_CHARS} characters. It also becomes the conversation's title. Omit it to use the title.`,
            ),
        })
        .strict(),
      toInput: ({ thread_id, name }, context) => ({
        threadId: thread_id ?? context.conversationId,
        name,
      }),
    },
    output: agentSpaceOutput,
    // A Space is in this organization, so the change shows only to its people.
    guardian: ({ thread_id }) => ({
      target: {
        ref: `Space of ${thread_id ?? "this Thread"}`,
        audience: "internal",
      },
    }),
  },
});
