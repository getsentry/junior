import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import {
  decodeConversationCursor,
  encodeConversationCursor,
} from "@/api/conversations/cursor";
import { readConversationEventPage } from "@/api/conversations/event-page";
import { readConversationAuthors } from "@/api/conversations/participants";
import { readConversationRecordFromSql } from "@/api/conversations/record";
import {
  mcpConversationIdSchema,
  mcpMessages,
  mcpMessageSchema,
} from "../conversation";
import {
  isConversationParticipant,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

// Report events read for one page. Tool calls and other events share this
// budget, so a page can hold fewer Messages than `limit`.
const EVENT_SCAN_LIMIT = 200;

/** Register `listConversationMessages`, which pages a transcript backward. */
export function registerListConversationMessagesTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  server.registerTool(
    "listConversationMessages",
    {
      title: "List conversation messages",
      description:
        "List the user and assistant messages of one conversation, oldest first, ending with the newest. Tool calls are not included.",
      inputSchema: {
        conversationId: mcpConversationIdSchema,
        before: z
          .string()
          .min(1)
          .max(1_000)
          .optional()
          .describe(
            "`nextCursor` from an earlier call. Lists the messages before it.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("Maximum number of messages."),
      },
      outputSchema: {
        messages: z.array(mcpMessageSchema),
        nextCursor: z
          .string()
          .optional()
          .describe("Set when older messages can exist."),
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ before, conversationId, limit }) => {
      const record = (await isConversationParticipant(
        app.sql.db(),
        user,
        conversationId,
      ))
        ? await readConversationRecordFromSql(app.sql.db(), conversationId)
        : undefined;
      if (!record) return mcpToolError("Conversation not found.");
      const beforeSeq = before
        ? decodeConversationCursor(app, { conversationId, cursor: before })?.seq
        : undefined;
      if (before && beforeSeq === undefined) {
        return mcpToolError(
          "The cursor is not valid. Omit `before` to read the newest messages.",
        );
      }
      if (record.conversation.transcriptPurgedAtMs !== undefined) {
        return mcpToolResult({ messages: [] });
      }
      // Participants can see private content.
      const page = await readConversationEventPage(app, {
        beforeSeq,
        canExposePayload: true,
        conversationId,
        limit: EVENT_SCAN_LIMIT,
      });
      const scanned = mcpMessages(
        page.events,
        (await readConversationAuthors(app.sql.db(), conversationId)).authors,
      );
      const messages = scanned.slice(-limit);
      const olderSeq =
        scanned.length > messages.length ? messages[0]?.seq : page.previousSeq;
      return mcpToolResult({
        messages,
        ...(olderSeq === undefined
          ? undefined
          : {
              nextCursor: encodeConversationCursor(app, {
                conversationId,
                seq: olderSeq,
              }),
            }),
      });
    },
  );
}
