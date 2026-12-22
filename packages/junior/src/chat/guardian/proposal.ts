import type { TurnWatch } from "@/chat/events/watch-creator";
import type { Source, ToolAnnotations } from "@sentry/junior-plugin-api";

export type ToolActionDecision = "allow" | "ask" | "deny";

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;

export const USER_AUTHORIZATION_LEVELS = [
  "high",
  "medium",
  "low",
  "unknown",
] as const;

export interface ToolActionEvidence {
  entries: Array<{
    role:
      | "assistant"
      | "user"
      | `tool ${string} call`
      | `tool ${string} result`;
    text: string;
  }>;
  omittedEntries: number;
}

export interface RootThreadMessage {
  author:
    | "user"
    | "assistant"
    | "other person"
    | "untrusted person"
    | "agent"
    | "event"
    | "system";
  text: string;
}

export interface RootThread {
  messages: RootThreadMessage[];
  truncated: boolean;
}

export type ScriptCallStatus = "completed" | "failed" | "rejected";

export interface ToolActionScript {
  calls: Array<{ input: string; status: ScriptCallStatus; toolName: string }>;
  omittedCalls: number;
  source: string;
}

export interface ToolActionProposal {
  context: {
    actor:
      | { platform: "local"; userId: string }
      | { platform: "slack"; teamId: string; userId: string }
      | { platform: "system"; name: string };
    threadId: string;
    lead?: true;
    source: Source;
    userIntent: string;
    automationInput?: string;
    watch?: TurnWatch;
  };
  evidence?: ToolActionEvidence;
  input: Record<string, unknown>;
  rootThread?: RootThread;
  script?: ToolActionScript;
  tool: {
    annotations?: ToolAnnotations;
    description: string;
    dispatcherName?: string;
    identity?: {
      id: string;
      name: string;
      plugin: string;
    };
    name: string;
    proposalDescription?: string;
    catalogSource?: {
      description: string;
      id: string;
    };
  };
}
