import * as acp from "@agentclientprotocol/sdk";
import { and, asc, eq } from "drizzle-orm";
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
const TITLE_ARGUMENTS = ["command", "path", "query", "url"];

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
  const text = [
    ...TITLE_ARGUMENTS.map((key) => args[key]),
    ...Object.values(args),
  ].find((value) => typeof value === "string");
  const title = [name, text?.replace(/\s+/g, " ").trim()]
    .filter(Boolean)
    .join(": ");
  const characters = Array.from(title);
  return characters.length > MAX_TITLE_LENGTH
    ? `${characters.slice(0, MAX_TITLE_LENGTH - 1).join("")}…`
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
  if (event.turnId !== turnId) return [];
  const { data } = event;
  if (data.type === "tool_execution_started") {
    return !isAnswerToolName(data.toolName)
      ? [
          {
            sessionUpdate: "tool_call_update",
            toolCallId: data.toolCallId,
            status: "in_progress",
          },
        ]
      : [];
  }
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

export async function withoutEarlierToolResults(
  db: JuniorDatabase,
  {
    events,
    threadId,
    turnId,
  }: { events: ThreadEvent[]; threadId: string; turnId: string },
): Promise<ThreadEvent[]> {
  if (!events.some(({ data }) => data.type === "tool_result")) return events;
  const [firstReply] = await db
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.turnId, turnId),
        eq(juniorThreadEvents.type, "assistant_message"),
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq))
    .limit(1);
  const replySeq = firstReply?.seq ?? Infinity;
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
