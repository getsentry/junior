/**
 * The exact request that Guardian reviews for one tool action.
 *
 * The gate builds it, and the Guardian evals build it as snapshots. Only
 * `context` is authoritative and comes from core. Each other field is
 * untrusted evidence.
 */
import type { TurnWatch } from "@/chat/events/watch-creator";
import type { Source, ToolAnnotations } from "@sentry/junior-plugin-api";

/** Outcome available to the action reviewer. */
export type ToolActionDecision = "allow" | "ask" | "deny";

/** Intrinsic risk of one action, as Guardian rates it. */
export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/** How clearly the user authorized one action, as Guardian rates it. */
export const USER_AUTHORIZATION_LEVELS = [
  "high",
  "medium",
  "low",
  "unknown",
] as const;
export type UserAuthorization = (typeof USER_AUTHORIZATION_LEVELS)[number];

/** One root Conversation message, labeled with its real author. */
export interface RootConversationMessage {
  /**
   * `user` is a message from the Run's own Actor. Only it can authorize an
   * action. Each other label is only context.
   */
  author: "user" | "assistant" | "other person" | "event" | "system";
  text: string;
}

/**
 * Bounded projection of the Run's own Conversation, read by core when
 * Guardian reviews one action.
 */
export interface RootConversation {
  messages: RootConversationMessage[];
  /** Older root messages are not in `messages`. */
  truncated: boolean;
}

/** Outcome of one earlier tool call of a Code Mode script. */
export type ScriptCallStatus = "completed" | "failed" | "rejected";

/**
 * Code Mode script that issued the action, bounded by core. It is untrusted
 * evidence: it shows where data in the input came from, and it never
 * authorizes the action.
 */
export interface ToolActionScript {
  /** Earlier tool calls of the same script, oldest first. */
  calls: Array<{ input: string; status: ScriptCallStatus; toolName: string }>;
  /** Older calls that are not in `calls`. */
  omittedCalls: number;
  source: string;
}

/** Exact model-review request; only core-supplied context carries authority. */
export interface ToolActionProposal {
  context: {
    actor:
      | { platform: "local"; userId: string }
      | { platform: "slack"; teamId: string; userId: string }
      | { platform: "system"; name: string };
    conversationId: string;
    /** Set when the Run is a Space's Lead. Core sets it from the Turn. */
    lead?: true;
    source: Source;
    userIntent: string;
    /** The Watch that started the Turn. */
    watch?: TurnWatch;
  };
  input: Record<string, unknown>;
  /** The root Conversation, with each message labeled by its real author. */
  rootConversation?: RootConversation;
  /** Set when a Code Mode script made the call. */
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
