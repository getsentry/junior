import type { AgentType } from "@/chat/child-agents/agent-types";
import type { ChildAgentKind } from "@/chat/child-agents/types";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";

export type AgentTurnSurface = "slack" | "api" | "scheduler" | "internal";

export type SpawnAgentInput = {
  agentType?: AgentType;
  fork?: boolean;
  kind?: ChildAgentKind;
  name?: string;
  reasoningLevel?: TurnReasoningLevel;
  task: string;
  title?: string;
};

export type SpawnAgentResult = {
  childThreadId: string;
};

export type SpawnAgent = (
  input: SpawnAgentInput,
  options: { signal?: AbortSignal; toolCallId: string },
) => Promise<SpawnAgentResult>;

export type MessageAgentInput = {
  to: string;
  text: string;
};

export type MessageAgentResult = {
  threadId: string;
  delivery: "noted" | "queued" | "started";
};

export type MessageAgent = (
  input: MessageAgentInput,
  options: { signal?: AbortSignal; toolCallId: string },
) => Promise<MessageAgentResult>;
