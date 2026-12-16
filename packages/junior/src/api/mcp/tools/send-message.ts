import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { appendThreadMessageForViewer } from "@/threads/create";
import { readThreadLastEventSeq } from "@/threads/event-page";
import { threadPendingMessageDeliverySchema } from "@/threads/schema/pending-messages";
import {
  mcpAcceptedMessageSchema,
  mcpThreadIdSchema,
  mcpIdempotencyKeySchema,
  mcpMessageTextSchema,
  mcpSendInputError,
  mcpUploadIdsSchema,
  readSentMessageFollowUp,
  withMcpAvatarPaths,
} from "../thread";
import {
  apiToolError,
  isThreadParticipant,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

export function registerSendMessageTool(
  server: McpServer,
  { app, attachmentStorage, queue, user }: McpToolContext,
): void {
  server.registerTool(
    "sendMessage",
    {
      title: "Send message",
      description:
        "Send a message as you to one of your threads. The agent answers in the background. When a turn is running, the message waits for it unless `delivery` is `interrupt`. Returns the messages that no turn has read yet and a `cursor`. Pass the `cursor` as `after` to getThread to read the reply.",
      inputSchema: z.object({
        threadId: mcpThreadIdSchema,
        message: mcpMessageTextSchema,
        idempotencyKey: mcpIdempotencyKeySchema,
        uploadIds: mcpUploadIdsSchema.optional(),
        delivery: threadPendingMessageDeliverySchema
          .default("defer")
          .describe(
            "`defer` waits for the running turn to end. `interrupt` joins the running turn at its next safe step. Use it to correct or add to the work in progress.",
          ),
      }),
      outputSchema: z.object(mcpAcceptedMessageSchema),
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
    },
    async ({ threadId, delivery, idempotencyKey, message, uploadIds }) => {
      const inputError = mcpSendInputError({
        idempotencyKey,
        message,
        uploadIds,
      });
      if (inputError) return mcpToolError(inputError);
      if (!(await isThreadParticipant(app.sql.db(), user, threadId))) {
        return mcpToolError("Thread not found.");
      }
      const lastSeq = await readThreadLastEventSeq(app.sql, threadId);
      let accepted;
      try {
        accepted = await appendThreadMessageForViewer(
          app,
          user,
          threadId,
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
      return mcpToolResult(
        withMcpAvatarPaths({
          ...accepted,
          ...(await readSentMessageFollowUp(app, user, accepted, lastSeq)),
        }),
      );
    },
  );
}
