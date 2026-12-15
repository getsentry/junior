import * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { THREADS_TOOL_SOURCE } from "../tool-source";

async function participantViewer(context: ToolRuntimeContext): Promise<User> {
  const user = (await context.resolveActorIdentity?.())?.user;
  if (!user) {
    throw new ToolInputError(
      "This person has no linked User, so they cannot join or leave. No change to the call can fix this.",
    );
  }
  return user;
}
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
