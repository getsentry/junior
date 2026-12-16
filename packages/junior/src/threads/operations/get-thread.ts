import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { throwApiError } from "@/api/http";
import { defineOperation, readAnnotations } from "@/api/operation";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import { readThreadDetail } from "@/threads/detail";
import { readThreadEventPageAfter } from "@/threads/event-page";
import type { ThreadReportEvent } from "@/threads/schema/thread";
import {
  mcpThread,
  mcpThreadIdSchema,
  mcpCursorSchema,
  mcpThreadSchema,
  mcpAuthorizationSchema,
  mcpLinkedWork,
  mcpLinkedWorkSchema,
  mcpMessages,
  mcpMessageSchema,
  type McpAuthors,
  type McpMessage,
  mcpPendingMessagesSchema,
  mcpToolMessage,
  mcpToolMessageSchema,
  mcpToolPendingMessage,
  mcpToolPendingMessagesSchema,
  readMcpPendingWork,
  withMcpReactions,
} from "@/api/mcp/thread";
import { isThreadParticipant } from "@/api/mcp/tool-context";

const RECENT_EVENT_LIMIT = 100;

const AFTER_EVENT_SCAN_LIMIT = 200;
const AFTER_MESSAGE_LIMIT = 20;

async function readMessagesAfter(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  threadId: string,
  afterSeq: number,
  authors: McpAuthors,
): Promise<{ messages: McpMessage[]; hasMore: boolean; seq: number }> {
  const page = await readThreadEventPageAfter(app, {
    afterSeq,
    canExposePayload: true,
    conversationId: threadId,
    limit: AFTER_EVENT_SCAN_LIMIT,
  });
  const scanned = mcpMessages(page.events, authors);
  const messages = await withMcpReactions(
    app.sql.db(),
    threadId,
    scanned.slice(0, AFTER_MESSAGE_LIMIT),
  );
  const cut = scanned.length > messages.length;
  return {
    messages,
    hasMore: cut || page.nextSeq !== undefined,
    seq: cut ? messages.at(-1)!.seq : (page.events.at(-1)?.seq ?? afterSeq),
  };
}

function latestTurnReasoning(
  events: readonly ThreadReportEvent[],
): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const data = events[index]!.data;
    if (data.type === "message") return undefined;
    if (data.type === "turn_lifecycle" && data.state === "started") {
      return undefined;
    }
    const parts =
      data.type === "assistant_message"
        ? data.parts
        : data.type === "tool_calls"
          ? (data.assistant?.parts ?? [])
          : [];
    for (let part = parts.length - 1; part >= 0; part -= 1) {
      const entry = parts[part]!;
      const text = entry.type === "reasoning" ? entry.text?.trim() : undefined;
      if (text) return text;
    }
  }
  return undefined;
}

const afterSchema = z
  .string()
  .min(1)
  .max(1_000)
  .optional()
  .describe(
    "`cursor` from sendMessage, createThread, or an earlier getThread call.",
  );

const includeReasoningDescription =
  "Also return `reasoning` while a Turn runs.";

const threadStateSchema = z.object({
  thread: mcpThreadSchema,
  lastReply: mcpMessageSchema
    .optional()
    .describe(
      "Newest assistant message in the recent events. Set only without `after`.",
    ),
  messages: z
    .array(mcpMessageSchema)
    .optional()
    .describe(
      "User and assistant messages after `after`, oldest first. Set only with `after`.",
    ),
  hasMore: z
    .boolean()
    .optional()
    .describe(
      "True when more messages already follow `cursor`. Call again now, also when `turnActive` is false.",
    ),
  reasoning: z
    .string()
    .optional()
    .describe(
      "The latest reasoning of the running Turn. Set only with `includeReasoning` while `turnActive` is true and the Turn has reasoning after its newest message.",
    ),
  linkedWork: mcpLinkedWorkSchema.optional(),
  pendingMessages: mcpPendingMessagesSchema,
  authorization: mcpAuthorizationSchema.optional(),
  cursor: mcpCursorSchema,
});

const mcpToolThreadStateSchema = z.object({
  thread: mcpThreadSchema,
  lastReply: mcpToolMessageSchema
    .optional()
    .describe(
      "Newest assistant message in the recent events. Set only without `after`.",
    ),
  messages: z
    .array(mcpToolMessageSchema)
    .optional()
    .describe(
      "User and assistant messages after `after`, oldest first. Set only with `after`.",
    ),
  hasMore: z
    .boolean()
    .optional()
    .describe(
      "True when more messages already follow `cursor`. Call again now, also when `turnActive` is false.",
    ),
  reasoning: z
    .string()
    .optional()
    .describe(
      "The latest reasoning of the running Turn. Set only with `includeReasoning` while `turnActive` is true and the Turn has reasoning after its newest message.",
    ),
  linkedWork: mcpLinkedWorkSchema.optional(),
  pendingMessages: mcpToolPendingMessagesSchema,
  authorization: mcpAuthorizationSchema.optional(),
  cursor: mcpCursorSchema,
});

function mcpToolThreadState(
  state: z.output<typeof threadStateSchema>,
): z.output<typeof mcpToolThreadStateSchema> {
  return {
    thread: state.thread,
    ...(state.lastReply
      ? { lastReply: mcpToolMessage(state.lastReply) }
      : undefined),
    ...(state.messages
      ? { messages: state.messages.map(mcpToolMessage) }
      : undefined),
    ...(state.hasMore ? { hasMore: state.hasMore } : undefined),
    ...(state.reasoning ? { reasoning: state.reasoning } : undefined),
    ...(state.linkedWork ? { linkedWork: state.linkedWork } : undefined),
    pendingMessages: state.pendingMessages.map(mcpToolPendingMessage),
    ...(state.authorization
      ? { authorization: state.authorization }
      : undefined),
    cursor: state.cursor,
  };
}

export const getThreadOperation = defineOperation({
  name: "getThread",
  description:
    "Get one thread: its metadata, including its summary, its linked work, the messages that no turn has read yet, and a `cursor`. Without `after`, it returns the last assistant reply. With `after`, it returns the messages after that point instead. To follow a thread, call it again with the newest `cursor` until `turnActive` is false and `hasMore` is not set. Use listThreadMessages for older messages.",
  input: z.object({
    threadId: mcpThreadIdSchema,
    after: afterSchema,
    includeReasoning: z
      .stringbool()
      .default(false)
      .describe(includeReasoningDescription),
  }),
  output: threadStateSchema,
  annotations: readAnnotations,
  run: async (user, { after, threadId, includeReasoning }, { app }) => {
    const afterSeq = after
      ? decodeThreadCursor(app, { conversationId: threadId, cursor: after })
          ?.seq
      : undefined;
    if (after && afterSeq === undefined) {
      throwApiError(
        400,
        "The cursor is not valid. Omit `after` to read the current state.",
      );
    }
    const detail = (await isThreadParticipant(app.sql.db(), user, threadId))
      ? await readThreadDetail(app, threadId, {
          limit: RECENT_EVENT_LIMIT,
          viewer: user,
        })
      : undefined;
    if (!detail) throwApiError(404, "Thread not found.");
    const newer =
      afterSeq === undefined
        ? undefined
        : detail.eventHistory.status === "expired"
          ? { messages: [], hasMore: false, seq: afterSeq }
          : await readMessagesAfter(
              app,
              threadId,
              afterSeq,
              detail.authors ?? {},
            );
    const latestReply = newer
      ? undefined
      : mcpMessages(detail.events, detail.authors ?? {})
          .filter((message) => message.role === "assistant")
          .at(-1);
    const [lastReply] = latestReply
      ? await withMcpReactions(app.sql.db(), threadId, [latestReply])
      : [];
    const reasoning =
      includeReasoning && detail.turnActive
        ? latestTurnReasoning(detail.events)
        : undefined;
    const linkedWork = mcpLinkedWork(detail);
    const cursorSeq = newer?.seq ?? detail.events.at(-1)?.seq ?? -1;
    return {
      thread: mcpThread(app, detail),
      ...(lastReply ? { lastReply } : undefined),
      ...(newer ? { messages: newer.messages } : undefined),
      ...(newer?.hasMore ? { hasMore: true } : undefined),
      ...(reasoning ? { reasoning } : undefined),
      ...(linkedWork.length > 0 ? { linkedWork } : undefined),
      ...(await readMcpPendingWork(app, user, threadId)),
      cursor: encodeThreadCursor(app, {
        conversationId: threadId,
        seq: cursorSeq,
      }),
    };
  },
  api: { method: "GET", path: "/api/threads/:threadId/state" },
  mcp: {
    title: "Get thread",
    scope: "conversations:read",
    input: {
      schema: z.object({
        threadId: mcpThreadIdSchema,
        after: afterSchema,
        includeReasoning: z
          .boolean()
          .default(false)
          .describe(includeReasoningDescription),
      }),
      toInput: ({ includeReasoning, ...input }) => ({
        ...input,
        includeReasoning: String(includeReasoning),
      }),
    },
    output: { schema: mcpToolThreadStateSchema, toOutput: mcpToolThreadState },
  },
});
