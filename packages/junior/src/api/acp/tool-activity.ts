import * as acp from "@agentclientprotocol/sdk";
import { and, eq, lt } from "drizzle-orm";
import { toolInvocation } from "@/chat/tool-runtime/catalog-tool-call";
import { isAnswerToolName } from "@/chat/turn-answer";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";
import {
  threadEventToolCalls,
  type ThreadEventToolCall,
} from "@/threads/event-text";
import { readToolResult } from "@/threads/events";
import type { ThreadEvent, ThreadEventStore } from "@/threads/history";

const MAX_TITLE_LENGTH = 120;

const TOOL_KINDS = new Map<string, acp.ToolKind>([
  ["bash", "execute"],
  ["codemode", "execute"],
  ["editFile", "edit"],
  ["readFile", "read"],
  ["searchTools", "search"],
  ["viewImage", "read"],
  ["webFetch", "fetch"],
  ["webSearch", "search"],
  ["writeFile", "edit"],
]);

function toolTitle(name: string, args: Record<string, unknown>): string {
  const text = Object.values(args).find((value) => typeof value === "string");
  const title = [name, text?.replace(/\s+/g, " ").trim()]
    .filter(Boolean)
    .join(": ");
  return title.length > MAX_TITLE_LENGTH
    ? `${title.slice(0, MAX_TITLE_LENGTH - 1)}…`
    : title;
}

function visibleToolCalls(data: ThreadEvent["data"]): ThreadEventToolCall[] {
  return threadEventToolCalls(data).filter(
    ({ name }) => !isAnswerToolName(name),
  );
}

export function toolUpdates(
  event: ThreadEvent,
  turnId: string,
): acp.SessionUpdate[] {
  const { data } = event;
  if (data.type === "tool_execution_started") {
    return event.idempotencyKey ===
      `tool_execution_started:${turnId}:${data.toolCallId}` &&
      !isAnswerToolName(data.toolName)
      ? [
          {
            sessionUpdate: "tool_call_update",
            toolCallId: data.toolCallId,
            status: "in_progress",
          },
        ]
      : [];
  }
  if (event.turnId !== turnId) return [];
  const result = readToolResult(data);
  if (result) {
    return result.toolName && isAnswerToolName(result.toolName)
      ? []
      : [
          {
            sessionUpdate: "tool_call_update",
            toolCallId: result.toolCallId,
            status: result.outcome === "error" ? "failed" : "completed",
          },
        ];
  }
  return visibleToolCalls(data).map((call) => {
    const { params, toolName } = toolInvocation(call.name, call.arguments);
    return {
      sessionUpdate: "tool_call",
      toolCallId: call.id,
      title: toolTitle(toolName, params),
      kind: TOOL_KINDS.get(toolName) ?? "other",
      status: "pending",
    };
  });
}

async function hasEarlierReply(
  db: JuniorDatabase,
  turn: { beforeSeq: number; threadId: string; turnId: string },
): Promise<boolean> {
  const rows = await db
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.threadId),
        eq(juniorThreadEvents.turnId, turn.turnId),
        eq(juniorThreadEvents.type, "assistant_message"),
        lt(juniorThreadEvents.seq, turn.beforeSeq),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function withoutEarlierToolResults(
  db: JuniorDatabase,
  {
    events,
    threadId,
    turnId,
  }: { events: ThreadEvent[]; threadId: string; turnId: string },
): Promise<ThreadEvent[]> {
  const first = events.find(
    ({ data }) =>
      data.type === "assistant_message" || data.type === "tool_result",
  );
  if (
    first?.data.type !== "tool_result" ||
    (await hasEarlierReply(db, { beforeSeq: first.seq, threadId, turnId }))
  ) {
    return events;
  }
  const replySeq =
    events.find(({ data }) => data.type === "assistant_message")?.seq ??
    Infinity;
  return events.filter(
    ({ data, seq }) => data.type !== "tool_result" || seq > replySeq,
  );
}

export async function unfinishedToolUpdates(
  eventStore: Pick<ThreadEventStore, "query">,
  threadId: string,
  turn: { terminalSeq: number; turnId: string },
): Promise<acp.SessionUpdate[]> {
  const {
    events: [reply],
  } = await eventStore.query(threadId, {
    beforeSeq: turn.terminalSeq,
    limit: 1,
    types: ["assistant_message"],
  });
  const calls =
    reply?.turnId === turn.turnId ? visibleToolCalls(reply.data) : [];
  if (!reply || calls.length === 0) return [];
  const { events } = await eventStore.query(threadId, {
    afterSeq: reply.seq,
    beforeSeq: turn.terminalSeq,
    limit: threadEventToolCalls(reply.data).length,
    types: ["tool_result"],
  });
  const finished = new Set(
    events.map(({ data }) => readToolResult(data)?.toolCallId),
  );
  return calls
    .filter(({ id }) => !finished.has(id))
    .map(({ id }) => ({
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      status: "failed",
    }));
}
