/** Own the agent tool fields that the Thread participation operations share. */
import * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { THREADS_TOOL_SOURCE } from "../tool-source";

// The actor comes from the runtime, not from model arguments, so a tool
// cannot join or leave for another person.
async function participantViewer(context: ToolRuntimeContext): Promise<User> {
  const user = (await context.resolveActorIdentity?.())?.user;
  if (!user) {
    throw new ToolInputError(
      "This person has no linked User, so they cannot join or leave. No change to the call can fix this.",
    );
  }
  return user;
}

// Join and Leave change only the requester's own feed and access.
export const agentParticipation = {
  exposure: "deferred" as const,
  source: THREADS_TOOL_SOURCE,
  viewer: participantViewer,
  input: {
    schema: z
      .object({
        thread_id: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("The root conversation. Omit it for this conversation."),
      })
      .strict(),
    toInput: (
      { thread_id }: { thread_id?: string },
      context: ToolRuntimeContext,
    ) => ({ threadId: thread_id ?? context.conversationId }),
  },
  output: {
    schema: z
      .object({
        archived_at: z
          .string()
          .nullable()
          .describe("Set when the conversation is archived for everyone."),
      })
      .strict(),
    toOutput: ({ archivedAt }: { archivedAt: string | null }) => ({
      archived_at: archivedAt,
    }),
  },
};
