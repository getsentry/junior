import * as z from "zod";
import { throwApiError } from "@/api/http";
import { defineOperation, readAnnotations } from "@/api/operation";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import { readThreadEventPage } from "@/threads/event-page";
import { readThreadAuthors } from "@/threads/participants";
import { readThreadRecordFromSql } from "@/threads/record";
import {
  mcpThreadIdSchema,
  mcpMessages,
  mcpAgentMessage,
  mcpAgentMessageSchema,
  mcpMessageSchema,
} from "@/api/mcp/thread";
import { isThreadParticipant } from "@/api/mcp/tool-context";

// Report events read for one page. Tool calls and other events share this
// budget, so a page can hold fewer Messages than `limit`.
const EVENT_SCAN_LIMIT = 200;

const messagePageSchema = z.object({
  messages: z.array(mcpMessageSchema),
  nextCursor: z
    .string()
    .optional()
    .describe("Set when older messages can exist."),
});

/** Page the user and assistant Messages of one Thread backward. */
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
    // Participants can see private content.
    const page = await readThreadEventPage(app, {
      beforeSeq,
      canExposePayload: true,
      conversationId: threadId,
      limit: EVENT_SCAN_LIMIT,
    });
    const scanned = mcpMessages(
      page.events,
      (await readThreadAuthors(app.sql.db(), threadId)).authors,
    );
    const messages = scanned.slice(-limit);
    const olderSeq =
      scanned.length > messages.length ? messages[0]?.seq : page.previousSeq;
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
    // Photo paths, cards, and Event counts exist for the iOS app, which
    // reads them from the REST API.
    output: {
      schema: messagePageSchema.extend({
        messages: z.array(mcpAgentMessageSchema),
      }),
      toOutput: ({ messages, ...page }) => ({
        ...page,
        messages: messages.map(mcpAgentMessage),
      }),
    },
  },
});
