import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { createThreadForViewer } from "@/threads/create";
import { threadTitleSchema } from "@/threads/schema/title";
import {
  mcpAgentAcceptedMessageSchema,
  mcpAgentPendingMessages,
  mcpIdempotencyKeySchema,
  mcpMessageTextSchema,
  mcpSendInputError,
  mcpUploadIdsSchema,
  readSentMessageFollowUp,
} from "../thread";
import {
  apiToolError,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/**
 * Register `createConversation`, which starts a dashboard Conversation with
 * the user's first message. Junior starts a Turn for it.
 */
export function registerCreateThreadTool(
  server: McpServer,
  { app, attachmentStorage, queue, user }: McpToolContext,
): void {
  server.registerTool(
    "createThread",
    {
      title: "Create thread",
      description:
        "Start a new thread as you, with a first message. The agent works on it in the background. Returns the messages that no turn has read yet and a `cursor`. Pass the `cursor` as `after` to getThread to read the reply.",
      inputSchema: {
        message: mcpMessageTextSchema,
        title: threadTitleSchema
          .optional()
          .describe(
            "Short title for the thread. Omit it to generate one from the message.",
          ),
        visibility: z
          .enum(["private", "public"])
          .default("private")
          .describe(
            "`private` keeps it to its participants. `public` lets people in your workspace find and read it.",
          ),
        idempotencyKey: mcpIdempotencyKeySchema,
        uploadIds: mcpUploadIdsSchema.optional(),
      },
      outputSchema: mcpAgentAcceptedMessageSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
    },
    async ({ idempotencyKey, message, title, uploadIds, visibility }) => {
      const inputError = mcpSendInputError({
        idempotencyKey,
        message,
        uploadIds,
      });
      if (inputError) return mcpToolError(inputError);
      let accepted;
      try {
        accepted = await createThreadForViewer(
          app,
          user,
          {
            idempotencyKey: idempotencyKey ?? randomUUID(),
            message,
            ...(title ? { title } : undefined),
            ...(uploadIds ? { uploadIds } : undefined),
            visibility,
          },
          { attachmentStorage, queue },
        );
      } catch (error) {
        return apiToolError(error);
      }
      // A new Thread has no events yet.
      const { pendingMessages, ...followUp } = await readSentMessageFollowUp(
        app,
        user,
        accepted,
        -1,
      );
      return mcpToolResult({
        ...accepted,
        ...followUp,
        ...(pendingMessages
          ? { pendingMessages: mcpAgentPendingMessages(pendingMessages) }
          : undefined),
      });
    },
  );
}
