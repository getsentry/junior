import type { AgentRunResult } from "@/chat/services/turn-result";
import type { AgentTurnUsage } from "@/usage";

export type AgentSuspensionReason = "timeout" | "yield" | "retry";

export type AgentRunOutcome =
  | { status: "completed"; result: AgentRunResult }
  | {
      status: "suspended";
      reason: AgentSuspensionReason;
      resumeVersion: number;
      usage?: AgentTurnUsage;
    }
  | {
      status: "awaiting_auth";
      providerDisplayName: string;
      requestText?: string;
      usage?: AgentTurnUsage;
    };

export function completedAgentRun(result: AgentRunResult): AgentRunOutcome {
  return { status: "completed", result };
}
