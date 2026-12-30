import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import * as z from "zod";
import { throwApiError } from "@/operations/http";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import { readThreadDetail } from "@/threads/operations/thread-detail";
import {
  cutThreadEventPage,
  readThreadEventPageAfter,
} from "@/threads/event-page";
import type { ThreadReportEvent } from "@/threads/schema/thread";
import {
  mcpThread,
  mcpThreadIdSchema,
  mcpCursorSchema,
  mcpThreadSchema,
  mcpAuthorizationsSchema,
  mcpLinkedWork,
  mcpLinkedWorkSchema,
  lastMcpReply,
  mcpMessages,
  mcpMessageSchema,
  type McpAuthors,
  type McpMessage,
  mcpPendingMessagesSchema,
  mcpToolMessages,
  mcpToolMessageSchema,
  mcpToolPendingMessage,
  mcpToolPendingMessagesSchema,
  readMcpPendingWork,
  withMcpReactions,
} from "@/threads/operations/mcp-thread";
import { readMcpQuestions } from "@/threads/operations/mcp-questions";
import { isThreadParticipant } from "@/threads/access";

const RECENT_EVENT_LIMIT = 100;

const AFTER_EVENT_SCAN_LIMIT = 200;
const AFTER_MESSAGE_LIMIT = 20;

async function readMessagesAfter(
  app: Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  afterSeq: number,
  authors: McpAuthors,
): Promise<{ messages: McpMessage[]; hasMore: boolean; seq: number }> {
  const page = await readThreadEventPageAfter(app, {
    afterSeq,
    canExposePayload: true,
    threadId,
    limit: AFTER_EVENT_SCAN_LIMIT,
  });
  const { items, seq, hasMore } = cutThreadEventPage(
    page,
    afterSeq,
    mcpMessages(
      page.events,
      authors,
      await readMcpQuestions(app.sql.db(), threadId, page.events),
    ),
    AFTER_MESSAGE_LIMIT,
  );
  return {
    messages: await withMcpReactions(app.sql.db(), threadId, items),
    hasMore,
    seq,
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
      "Newest assistant message in the recent events, with the files that the agent sent in the same Turn. Set only without `after`.",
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
  authorizations: mcpAuthorizationsSchema.optional(),
  cursor: mcpCursorSchema,
});

const mcpToolThreadStateSchema = z.object({
  thread: mcpThreadSchema,
  lastReply: mcpToolMessageSchema
    .optional()
    .describe(
      "Newest assistant message in the recent events, with the files that the agent sent in the same Turn. Set only without `after`.",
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
  pendingMessages: mcpToolPendingMessagesSchema,
  authorizations: mcpAuthorizationsSchema.optional(),
  cursor: mcpCursorSchema,
});

function mcpToolThreadState(
  state: z.output<typeof threadStateSchema>,
): z.output<typeof mcpToolThreadStateSchema> {
  const [lastReply] = state.lastReply ? mcpToolMessages([state.lastReply]) : [];
  return {
    thread: state.thread,
    ...(lastReply ? { lastReply } : undefined),
    ...(state.messages
      ? { messages: mcpToolMessages(state.messages) }
      : undefined),
    ...(state.hasMore ? { hasMore: state.hasMore } : undefined),
    pendingMessages: state.pendingMessages.map(mcpToolPendingMessage),
    ...(state.authorizations
      ? { authorizations: state.authorizations }
      : undefined),
    cursor: state.cursor,
  };
}

export const getThreadOperation = defineOperation({
  name: "getThread",
  description:
    "Get one thread: its metadata, including its summary, the messages that no turn has read yet, and a `cursor`. Without `after`, it returns the last assistant reply. With `after`, it returns the messages after that point instead. To follow a thread, call it again with the newest `cursor` until `turnActive` is false and `hasMore` is not set. Use listThreadMessages for older messages.",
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
      ? decodeThreadCursor(app, { threadId, cursor: after })?.seq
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
      : lastMcpReply(detail.events, detail.authors ?? {});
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
        threadId,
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
      }),
      toInput: (input) => input,
    },
    output: { schema: mcpToolThreadStateSchema, toOutput: mcpToolThreadState },
  },
});
