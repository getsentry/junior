import type {
  AgentUpdate,
  AgentUpdateStatus,
} from "@/chat/child-agents/agent-update";
import { piMessageFromHistoryItem } from "@/core/history/items";
import { readTurnAnswer } from "@/chat/turn-answer";
import type {
  ThreadEvent,
  ThreadEventStore,
  ThreadTurnFailureCode,
} from "./history";
import type { ThreadKind } from "./store";

const TURN_ANSWER_PAGE_SIZE = 20;

export interface EndedTurn {
  conversationId: string;
  outcome: "success" | "no_reply" | "cancelled" | "blocked";
  startSeq: number;
  terminalSeq: number;
  turnId: string;
  answerText?: string | undefined;
}

async function readTurnEvents(
  events: ThreadEventStore,
  turn: EndedTurn,
  types: ["message", "message_updated"] | ["tool_result"],
): Promise<ThreadEvent[]> {
  const page = await events.query(turn.conversationId, {
    beforeSeq: turn.terminalSeq,
    limit: TURN_ANSWER_PAGE_SIZE,
    types,
  });
  return page.events.filter((event) => event.seq > turn.startSeq);
}

async function readReplyText(
  events: ThreadEventStore,
  turn: EndedTurn,
): Promise<string> {
  const prefix = `${turn.turnId}:assistant:`;
  const replies = (
    await readTurnEvents(events, turn, ["message", "message_updated"])
  ).flatMap((event) =>
    (event.data.type === "message" || event.data.type === "message_updated") &&
    event.data.role === "assistant" &&
    event.data.messageId.startsWith(prefix)
      ? [event.data.text]
      : [],
  );
  return replies.at(-1) ?? "";
}

async function readAnswerText(
  events: ThreadEventStore,
  turn: EndedTurn,
): Promise<string> {
  const results = (await readTurnEvents(events, turn, ["tool_result"])).flatMap(
    (event) =>
      event.data.type === "tool_result"
        ? [piMessageFromHistoryItem(event.data)]
        : [],
  );
  const answer = readTurnAnswer(results);
  if (!answer) return "";
  if ("noReply" in answer) return answer.noReply.note ?? "";
  if ("blocked" in answer) return answer.blocked.missing;
  return answer.reply.text;
}

export const TURN_OUTCOME_STATUSES = {
  blocked: "blocked",
  cancelled: undefined,
  no_reply: "done",
  success: "done",
} as const satisfies Record<
  EndedTurn["outcome"],
  Extract<AgentUpdateStatus, "blocked" | "done"> | undefined
>;

export async function readTurnUpdate(
  events: ThreadEventStore,
  turn: EndedTurn,
): Promise<AgentUpdate | undefined> {
  const status = TURN_OUTCOME_STATUSES[turn.outcome];
  if (!status) return undefined;
  return {
    status,
    text:
      turn.outcome === "success"
        ? await readReplyText(events, turn)
        : (turn.answerText ?? (await readAnswerText(events, turn))),
  };
}

export function failedTurnUpdate(
  failureCode: ThreadTurnFailureCode,
  failureText?: string,
): AgentUpdate {
  return {
    status: "failed",
    text: failureText?.trim() || `The Turn failed: ${failureCode}.`,
  };
}

export function workerLostTurnUpdate(kind: ThreadKind): AgentUpdate {
  return {
    status: "failed",
    text: `This ${kind} stopped because its worker failed repeatedly.`,
  };
}
