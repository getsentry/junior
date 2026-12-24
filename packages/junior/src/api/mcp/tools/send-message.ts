import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { appendThreadMessageForViewer } from "@/threads/actions/create";
import { readThreadLastEventSeq } from "@/threads/event-page";
import { threadPendingMessageDeliverySchema } from "@/threads/schema/pending-messages";
import {
  mcpToolAcceptedMessage,
  mcpToolAcceptedMessageSchema,
  mcpThreadIdSchema,
  mcpIdempotencyKeySchema,
  mcpMessageTextSchema,
  readSentMessageFollowUp,
} from "@/threads/operations/mcp-thread";
import {
  apiToolError,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "@/operations/mcp-tool-context";
import { isThreadParticipant } from "@/threads/access";

export function registerSendMessageTool(
  server: McpServer,
  { app, attachmentStorage, user }: McpToolContext<AppContext>,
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
        delivery: threadPendingMessageDeliverySchema
          .default("defer")
          .describe(
            "`defer` waits for the running turn to end. `interrupt` joins the running turn at its next safe step. Use it to correct or add to the work in progress.",
          ),
      }),
      outputSchema: mcpToolAcceptedMessageSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
    },
    async ({ threadId, delivery, idempotencyKey, message }) => {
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
          },
          { attachmentStorage },
          delivery,
        );
      } catch (error) {
        return apiToolError(error);
      }
      return mcpToolResult(
        mcpToolAcceptedMessage({
          ...accepted,
          ...(await readSentMessageFollowUp(app, user, accepted, lastSeq)),
        }),
      );
    },
  );
}
