import type { AppContext } from "@/app/context-types";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import {
  decodeConversationCursor,
  encodeConversationCursor,
} from "@/conversations/cursor";
import { readConversationDetail } from "@/conversations/detail";
import { readConversationEventPageAfter } from "@/conversations/event-page";
import type { ConversationReportEvent } from "@/conversations/schema/conversation";
import {
  mcpConversation,
  mcpConversationIdSchema,
  mcpCursorSchema,
  mcpConversationSchema,
  mcpAuthorizationSchema,
  mcpLinkedWork,
  mcpLinkedWorkSchema,
  mcpMessages,
  mcpMessageSchema,
  type McpAuthors,
  type McpMessage,
  mcpPendingMessagesSchema,
  readMcpPendingWork,
} from "../conversation";
import {
  isConversationParticipant,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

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
  conversationId: string,
  afterSeq: number,
  authors: McpAuthors,
): Promise<{ messages: McpMessage[]; hasMore: boolean; seq: number }> {
  // Participants can see private content.
  const page = await readConversationEventPageAfter(app, {
    afterSeq,
    canExposePayload: true,
    conversationId,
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
  events: readonly ConversationReportEvent[],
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

/**
 * Register `getConversation`. It returns metadata, the summary, and the last
 * Reply or the Messages after a cursor, not the whole transcript.
 */
export function registerGetConversationTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  server.registerTool(
    "getConversation",
    {
      title: "Get conversation",
      description:
        "Get one conversation: its metadata, including its summary, its linked work, the messages that no turn has read yet, and a `cursor`. Without `after`, it returns the last assistant reply. With `after`, it returns the messages after that point instead. To follow a conversation, call it again with the newest `cursor` until `turnActive` is false and `hasMore` is not set. Use listConversationMessages for older messages.",
      inputSchema: {
        conversationId: mcpConversationIdSchema,
        after: z
          .string()
          .min(1)
          .max(1_000)
          .optional()
          .describe(
            "`cursor` from sendMessage, createConversation, or an earlier getConversation call.",
          ),
        includeReasoning: z
          .boolean()
          .default(false)
          .describe("Also return `reasoning` while a Turn runs."),
      },
      outputSchema: {
        conversation: mcpConversationSchema,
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
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ after, conversationId, includeReasoning }) => {
      const afterSeq = after
        ? decodeConversationCursor(app, { conversationId, cursor: after })?.seq
        : undefined;
      if (after && afterSeq === undefined) {
        return mcpToolError(
          "The cursor is not valid. Omit `after` to read the current state.",
        );
      }
      const detail = (await isConversationParticipant(
        app.sql.db(),
        user,
        conversationId,
      ))
        ? await readConversationDetail(app, conversationId, {
            limit: RECENT_EVENT_LIMIT,
            viewer: user,
          })
        : undefined;
      if (!detail) return mcpToolError("Conversation not found.");
      // Read the Messages after the status. A client that sees a finished
      // status then also gets every Message that the Turn wrote.
      const newer =
        afterSeq === undefined
          ? undefined
          : detail.eventHistory.status === "expired"
            ? { messages: [], hasMore: false, seq: afterSeq }
            : await readMessagesAfter(
                app,
                conversationId,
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
      return mcpToolResult({
        conversation: mcpConversation(app, detail),
        ...(lastReply ? { lastReply } : undefined),
        ...(newer ? { messages: newer.messages } : undefined),
        ...(newer?.hasMore ? { hasMore: true } : undefined),
        ...(reasoning ? { reasoning } : undefined),
        ...(linkedWork.length > 0 ? { linkedWork } : undefined),
        ...(await readMcpPendingWork(app, user, conversationId)),
        cursor: encodeConversationCursor(app, {
          conversationId: conversationId,
          seq: cursorSeq,
        }),
      });
    },
  );
}
