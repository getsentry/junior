import * as z from "zod";
import { throwApiError } from "@/api/http";
import { defineOperation, readAnnotations } from "@/api/operation";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import { readThreadEventPage } from "@/threads/event-page";
import { readThreadAuthors } from "@/threads/participants";
import { readThreadRecordFromSql } from "@/threads/record";
import {
  mcpThreadIdSchema,
  mcpMessageEntries,
  mcpMessageSchema,
  withMcpReactions,
  mcpToolMessage,
  mcpToolMessageSchema,
} from "@/api/mcp/thread";
import { isThreadParticipant } from "@/api/mcp/tool-context";

const EVENT_SCAN_LIMIT = 200;

const messagePageSchema = z.object({
  messages: z.array(mcpMessageSchema),
  nextCursor: z
    .string()
    .optional()
    .describe("Set when older messages can exist."),
});

export const listThreadMessagesOperation = defineOperation({
  name: "listThreadMessages",
  description:
    "List the user and assistant messages of one thread, oldest first, ending with the newest. Tool calls are not included.",
  input: z.object({
    threadId: mcpThreadIdSchema,
    before: z
      .string()
      .min(1)
      .max(1_000)
      .optional()
      .describe(
        "`nextCursor` from an earlier call. Lists the messages before it.",
      ),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe("Maximum number of messages."),
  }),
  output: messagePageSchema,
  annotations: readAnnotations,
  run: async (user, { before, threadId, limit }, { app }) => {
    const record = (await isThreadParticipant(app.sql.db(), user, threadId))
      ? await readThreadRecordFromSql(app.sql.db(), threadId)
      : undefined;
    if (!record) throwApiError(404, "Thread not found.");
    const beforeSeq = before
      ? decodeThreadCursor(app, { conversationId: threadId, cursor: before })
          ?.seq
      : undefined;
    if (before && beforeSeq === undefined) {
      throwApiError(
        400,
        "The cursor is not valid. Omit `before` to read the newest messages.",
      );
    }
    if (record.conversation.transcriptPurgedAtMs !== undefined) {
      return { messages: [] };
    }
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
    const messages = await withMcpReactions(
      app.sql.db(),
      threadId,
      entries.map((entry) => entry.message),
    );
    const olderSeq =
      scanned.length > entries.length ? entries[0]?.firstSeq : page.previousSeq;
    return {
      messages,
      ...(olderSeq === undefined
        ? undefined
        : {
            nextCursor: encodeThreadCursor(app, {
              conversationId: threadId,
              seq: olderSeq,
            }),
          }),
    };
  },
  api: { method: "GET", path: "/api/threads/:threadId/messages" },
  mcp: {
    title: "List thread messages",
    scope: "conversations:read",
    output: {
      schema: messagePageSchema.extend({
        messages: z.array(mcpToolMessageSchema),
      }),
      toOutput: ({ messages, ...page }) => ({
        ...page,
        messages: messages.map(mcpToolMessage),
      }),
    },
  },
});
