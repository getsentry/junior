import * as z from "zod";
import { defineOperation } from "@/api/operation";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { removeSpaceForViewer } from "@/threads/space";
import { readThreadSpace } from "../configuration";
import { spaceIdFields } from "../schema/space";
import { SPACES_TOOL_SOURCE } from "../tool-source";

/**
 * Turn a Space back into its root Thread. The root and its children
 * stay, and the Space's instructions and configuration are deleted.
 */
export const removeSpaceOperation = defineOperation({
  name: "removeSpace",
  description:
    "Turn a space that you are a member of back into a plain conversation. Its conversations stay, and its instructions and configuration are deleted. Returns the conversation that was its root.",
  input: z.object(spaceIdFields).strict(),
  output: z
    .object({
      threadId: z.string().describe("The conversation that was the root."),
    })
    .strict(),
  annotations: {
    destructiveHint: true,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (viewer, { spaceId }, { app }) => ({
    threadId: await removeSpaceForViewer(app, viewer, spaceId),
  }),
  api: { method: "DELETE", path: "/api/spaces/:spaceId" },
  mcp: { title: "Remove space", scope: "conversations:manage" },
  agent: {
    exposure: "deferred",
    source: SPACES_TOOL_SOURCE,
    approvalMode: "review",
    description:
      "Turn the Space that this conversation is in back into a plain conversation, when the person asks for it. Its conversations stay, and its instructions and configuration are deleted. The person must be a member. Returns the conversation that was its root.",
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they cannot remove a Space. No change to the call can fix this.",
        );
      }
      return user;
    },
    // The tool changes only this Thread's Space, so no Space's data
    // reaches a Thread outside it (`policies/conversation-access.md`).
    input: {
      schema: z.object({}).strict(),
      toInput: async (_input, context) => {
        const space = await readThreadSpace(
          context.app,
          context.conversationId,
        );
        if (!space) {
          throw new ToolInputError(
            "This conversation is in no Space. No change to the call can fix this.",
          );
        }
        return { spaceId: space.id };
      },
    },
    output: {
      schema: z.object({ thread_id: z.string() }).strict(),
      toOutput: ({ threadId }) => ({ thread_id: threadId }),
    },
    // A Space is in this organization, so the change shows only to its people.
    guardian: () => ({
      target: { ref: "Space of this Thread", audience: "internal" },
    }),
  },
});
