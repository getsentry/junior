import * as z from "zod";
import { throwApiError } from "@/operations/http";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import { readThreadEventPage } from "@/threads/event-page";
import { readThreadAuthors } from "@/threads/participants";
import { readThreadRecordFromSql } from "@/threads/record";
import {
  mcpThreadIdSchema,
  mcpMessages,
  mcpMessageSchema,
  withMcpReactions,
  mcpToolMessages,
  mcpToolMessageSchema,
} from "@/threads/operations/mcp-thread";
import { readMcpQuestions } from "@/threads/operations/mcp-questions";
import { isThreadParticipant } from "@/operations/mcp-tool-context";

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
      ? decodeThreadCursor(app, { threadId, cursor: before })?.seq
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
      threadId,
      limit: EVENT_SCAN_LIMIT,
    });
    const [{ authors }, questions] = await Promise.all([
      readThreadAuthors(app.sql.db(), threadId),
      readMcpQuestions(app.sql.db(), threadId, page.events),
    ]);
    const scanned = mcpMessages(page.events, authors, questions);
    const messages = await withMcpReactions(
      app.sql.db(),
      threadId,
      scanned.slice(-limit),
    );
    const olderSeq =
      scanned.length > messages.length ? messages[0]?.seq : page.previousSeq;
    return {
      messages,
      ...(olderSeq === undefined
        ? undefined
        : {
            nextCursor: encodeThreadCursor(app, {
              threadId,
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
        messages: mcpToolMessages(messages),
      }),
    },
  },
});
