import type { ChildAgentResult } from "./schema/child-agents";
import type { ThreadTurnFailureCode } from "./history";
import type { ThreadKind } from "@/records/thread-values";

export type AgentUpdateStatus = ChildAgentResult | "stopped" | "waiting";

export interface AgentUpdate {
  status: AgentUpdateStatus;
  text: string;
}

export interface EndedTurn {
  threadId: string;
  outcome: "success" | "no_reply" | "cancelled" | "blocked";
  startSeq: number;
  terminalSeq: number;
  turnId: string;
  answerText?: string | undefined;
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
