import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { encodeConversationCursor } from "@/conversations/cursor";
import { appendConversationMessageForViewer } from "@/conversations/create";
import {
  readConversationLastEventSeq,
  readConversationMessageEventSeq,
} from "@/conversations/event-page";
import { conversationPendingMessageDeliverySchema } from "@/conversations/schema/pending-messages";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
import {
  mcpAcceptedMessageSchema,
  mcpConversationIdSchema,
  mcpIdempotencyKeySchema,
  mcpMessageTextSchema,
  mcpSendInputError,
  mcpUploadIdsSchema,
  readMcpPendingWorkAfterSend,
} from "../conversation";
import {
  apiToolError,
  isConversationParticipant,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/**
 * Register `sendMessage`, which adds the user's message to a Conversation.
 * Junior reads it in a new Turn, or after the running Turn.
 */
export function registerSendMessageTool(
  server: McpServer,
  { app, attachmentStorage, queue, user }: McpToolContext,
): void {
  server.registerTool(
    "sendMessage",
    {
      title: "Send message",
      description:
        "Send a message as you to one of your conversations. The agent answers in the background. When a turn is running, the message waits for it unless `delivery` is `interrupt`. Returns the messages that no turn has read yet and a `cursor`. Pass the `cursor` as `after` to getConversation to read the reply.",
      inputSchema: {
        conversationId: mcpConversationIdSchema,
        message: mcpMessageTextSchema,
        idempotencyKey: mcpIdempotencyKeySchema,
        uploadIds: mcpUploadIdsSchema.optional(),
        delivery: conversationPendingMessageDeliverySchema
          .default("defer")
          .describe(
            "`defer` waits for the running turn to end. `interrupt` joins the running turn at its next safe step. Use it to correct or add to the work in progress.",
          ),
      },
      outputSchema: mcpAcceptedMessageSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
    },
    async ({
      conversationId,
      delivery,
      idempotencyKey,
      message,
      uploadIds,
    }) => {
      const inputError = mcpSendInputError({
        idempotencyKey,
        message,
        uploadIds,
      });
      if (inputError) return mcpToolError(inputError);
      if (
        !(await isConversationParticipant(app.sql.db(), user, conversationId))
      ) {
        return mcpToolError("Conversation not found.");
      }
      // Read the position before the send, so the reply always comes after it.
      const lastSeq = await readConversationLastEventSeq(
        app.sql,
        conversationId,
      );
      let accepted;
      try {
        accepted = await appendConversationMessageForViewer(
          app,
          user,
          conversationId,
          {
            idempotencyKey: idempotencyKey ?? randomUUID(),
            message,
            ...(uploadIds ? { uploadIds } : undefined),
          },
          { attachmentStorage, queue },
          delivery,
        );
      } catch (error) {
        return apiToolError(error);
      }
      // A retry can come after a Turn read the message and replied. Start
      // before the message then, so the cursor does not skip the reply.
      const messageSeq =
        accepted.status === "duplicate"
          ? await readConversationMessageEventSeq(
              app.sql,
              accepted.conversationId,
              accepted.messageId,
            )
          : undefined;
      return mcpToolResult({
        ...accepted,
        ...(await readMcpPendingWorkAfterSend(
          app,
          user,
          accepted.conversationId,
        )),
        cursor: encodeConversationCursor(app, {
          conversationId: accepted.conversationId,
          seq: messageSeq === undefined ? lastSeq : messageSeq - 1,
        }),
        url: getDashboardConversationLink(app, accepted.conversationId),
      });
    },
  );
}
