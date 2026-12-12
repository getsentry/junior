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
  mcpAgentMessage,
  mcpAgentMessageSchema,
  mcpAgentPendingMessages,
  mcpAgentPendingMessagesSchema,
  mcpMessageSchema,
  type McpAuthors,
  type McpMessage,
  mcpPendingMessagesSchema,
  readMcpPendingWork,
} from "@/api/mcp/thread";
import { isThreadParticipant } from "@/api/mcp/tool-context";

// The newest report events to search for the last Reply. A long tool run
// can push the Reply out of this window. Then `listConversationMessages`
// still finds it.
const RECENT_EVENT_LIMIT = 100;

// Report events read after `after`. Tool calls share this budget.
const AFTER_EVENT_SCAN_LIMIT = 200;
// Messages returned after `after`. Long replies can be large.
const AFTER_MESSAGE_LIMIT = 20;

/**
 * Read the Messages after a transcript position and the position to continue
 * from. The cursor stops at the last returned Message when more are left.
 */
async function readMessagesAfter(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  threadId: string,
  afterSeq: number,
  authors: McpAuthors,
): Promise<{ messages: McpMessage[]; hasMore: boolean; seq: number }> {
  // Participants can see private content.
  const page = await readThreadEventPageAfter(app, {
    afterSeq,
    canExposePayload: true,
    conversationId: threadId,
    limit: AFTER_EVENT_SCAN_LIMIT,
  });
  const scanned = mcpMessages(page.events, authors);
  const messages = scanned.slice(0, AFTER_MESSAGE_LIMIT);
  const cut = scanned.length > messages.length;
  return {
    messages,
    hasMore: cut || page.nextSeq !== undefined,
    seq: cut ? messages.at(-1)!.seq : (page.events.at(-1)?.seq ?? afterSeq),
  };
}

/**
 * Pick the latest reasoning of the running Turn, as the dashboard's live
 * step does. It stops at the newest Message or Turn start, so a reasoning
 * step that a Message or an earlier Turn closed does not show.
 */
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

const LAST_REPLY_DESCRIPTION =
  "Newest assistant message in the recent events. Set only without `after`.";
const MESSAGES_DESCRIPTION =
  "User and assistant messages after `after`, oldest first. Set only with `after`.";

const threadStateSchema = z.object({
  thread: mcpThreadSchema,
  lastReply: mcpMessageSchema.optional().describe(LAST_REPLY_DESCRIPTION),
  messages: z.array(mcpMessageSchema).optional().describe(MESSAGES_DESCRIPTION),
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

// MCP is for agents. The reasoning, linked work, photo paths, cards, and
// Event counts exist for the iOS app, which reads them from the REST API.
const mcpThreadStateSchema = threadStateSchema
  .omit({ linkedWork: true, reasoning: true })
  .extend({
    lastReply: mcpAgentMessageSchema
      .optional()
      .describe(LAST_REPLY_DESCRIPTION),
    messages: z
      .array(mcpAgentMessageSchema)
      .optional()
      .describe(MESSAGES_DESCRIPTION),
    pendingMessages: mcpAgentPendingMessagesSchema,
  });

/**
 * Read one Thread for a client that follows it: metadata, the summary, and
 * the last Reply or the Messages after a cursor, not the whole transcript.
 */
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
    // Read the Messages after the status. A client that sees a finished
    // status then also gets every Message that the Turn wrote.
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
    const lastReply = newer
      ? undefined
      : mcpMessages(detail.events, detail.authors ?? {})
          .filter((message) => message.role === "assistant")
          .at(-1);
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
      schema: z.object({ threadId: mcpThreadIdSchema, after: afterSchema }),
      toInput: (input) => ({ ...input, includeReasoning: "false" }),
    },
    output: {
      schema: mcpThreadStateSchema,
      toOutput: ({
        lastReply,
        linkedWork: _linkedWork,
        messages,
        pendingMessages,
        reasoning: _reasoning,
        ...state
      }) => ({
        ...state,
        pendingMessages: mcpAgentPendingMessages(pendingMessages),
        ...(lastReply ? { lastReply: mcpAgentMessage(lastReply) } : undefined),
        ...(messages ? { messages: messages.map(mcpAgentMessage) } : undefined),
      }),
    },
  },
});
