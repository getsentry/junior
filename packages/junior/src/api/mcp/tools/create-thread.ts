import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { createThreadForViewer } from "@/threads/actions/create";
import { threadTitleSchema } from "@/threads/schema/title";
import {
  mcpToolAcceptedMessage,
  mcpToolAcceptedMessageSchema,
  mcpIdempotencyKeySchema,
  mcpMessageTextSchema,
  readSentMessageFollowUp,
} from "@/threads/operations/mcp-thread";
import {
  apiToolError,
  mcpToolResult,
  type McpToolContext,
} from "@/operations/mcp-tool-context";

export function registerCreateThreadTool(
  server: McpServer,
  { app, attachmentStorage, user }: McpToolContext<AppContext>,
): void {
  server.registerTool(
    "createThread",
    {
      title: "Create thread",
      description:
        "Start a new thread as you, with a first message. The agent works on it in the background. Returns the messages that no turn has read yet and a `cursor`. Pass the `cursor` as `after` to getThread to read the reply.",
      inputSchema: z.object({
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
      }),
      outputSchema: mcpToolAcceptedMessageSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
    },
    async ({ idempotencyKey, message, title, visibility }) => {
      let accepted;
      try {
        accepted = await createThreadForViewer(
          app,
          user,
          {
            idempotencyKey: idempotencyKey ?? randomUUID(),
            message,
            ...(title ? { title } : undefined),
            visibility,
          },
          { attachmentStorage },
        );
      } catch (error) {
        return apiToolError(error);
      }
      return mcpToolResult(
        mcpToolAcceptedMessage({
          ...accepted,
          ...(await readSentMessageFollowUp(app, user, accepted, -1)),
        }),
      );
    },
  );
}
