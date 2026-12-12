import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import { readThreadEventPage } from "@/threads/event-page";
import { readThreadAuthors } from "@/threads/participants";
import { readThreadRecordFromSql } from "@/threads/record";
import {
  mcpThreadIdSchema,
  mcpMessageEntries,
  mcpMessageSchema,
} from "../thread";
import {
  isThreadParticipant,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

// Report events read for one page. Tool calls and other events share this
// budget, so a page can hold fewer Messages than `limit`.
const EVENT_SCAN_LIMIT = 200;

/** Register `listConversationMessages`, which pages a transcript backward. */
export function registerListThreadMessagesTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  server.registerTool(
    "listThreadMessages",
    {
      title: "List thread messages",
      description:
        "List the user and assistant messages of one thread, oldest first, ending with the newest. Tool calls are not included.",
      inputSchema: {
        threadId: mcpThreadIdSchema,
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
    async ({ before, threadId, limit }) => {
      const record = (await isThreadParticipant(app.sql.db(), user, threadId))
        ? await readThreadRecordFromSql(app.sql.db(), threadId)
        : undefined;
      if (!record) return mcpToolError("Thread not found.");
      const beforeSeq = before
        ? decodeThreadCursor(app, { conversationId: threadId, cursor: before })
            ?.seq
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
      const page = await readThreadEventPage(app, {
        beforeSeq,
        canExposePayload: true,
        conversationId: threadId,
        limit: EVENT_SCAN_LIMIT,
      });
      const scanned = mcpMessageEntries(
        page.events,
        (await readThreadAuthors(app.sql.db(), threadId)).authors,
      );
      const entries = scanned.slice(-limit);
      // Start the older page before the files that the oldest Message holds,
      // so they do not show again there.
      const olderSeq =
        scanned.length > entries.length
          ? entries[0]?.firstSeq
          : page.previousSeq;
      return mcpToolResult({
        messages: entries.map((entry) => entry.message),
        ...(olderSeq === undefined
          ? undefined
          : {
              nextCursor: encodeThreadCursor(app, {
                conversationId: threadId,
                seq: olderSeq,
              }),
            }),
      });
    },
  );
}
