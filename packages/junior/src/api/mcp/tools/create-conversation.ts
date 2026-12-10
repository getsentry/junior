import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { encodeConversationCursor } from "@/conversations/cursor";
import * as z from "zod";
import { createConversationForViewer } from "@/conversations/create";
import { conversationTitleSchema } from "@/conversations/schema/title";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
import {
  mcpAcceptedMessageSchema,
  mcpIdempotencyKeySchema,
  mcpMessageTextSchema,
  mcpSendInputError,
  mcpUploadIdsSchema,
  readMcpPendingWorkAfterSend,
} from "../conversation";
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
export function registerCreateConversationTool(
  server: McpServer,
  { app, attachmentStorage, queue, user }: McpToolContext,
): void {
  server.registerTool(
    "createConversation",
    {
      title: "Create conversation",
      description:
        "Start a new conversation as you, with a first message. The agent works on it in the background. Returns the messages that no turn has read yet and a `cursor`. Pass the `cursor` as `after` to getConversation to read the reply.",
      inputSchema: {
        message: mcpMessageTextSchema,
        title: conversationTitleSchema
          .optional()
          .describe(
            "Short title for the conversation. Omit it to generate one from the message.",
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
      outputSchema: mcpAcceptedMessageSchema,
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
        accepted = await createConversationForViewer(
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
      return mcpToolResult({
        ...accepted,
        ...(await readMcpPendingWorkAfterSend(
          app,
          user,
          accepted.conversationId,
        )),
        // A new Conversation has no events yet.
        cursor: encodeConversationCursor(app, {
          conversationId: accepted.conversationId,
          seq: -1,
        }),
        url: getDashboardConversationLink(app, accepted.conversationId),
      });
    },
  );
}
