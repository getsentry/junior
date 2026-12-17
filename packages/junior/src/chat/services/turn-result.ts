import * as z from "zod";
import { type NoReply } from "@/chat/no-reply";
import type { PiMessage } from "@/core/model/pi-messages";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";
import type { AgentTurnUsage } from "@/usage";
import type { SandboxRef } from "@/chat/sandbox/ref";
import { isToolResultError, isToolResultMessage } from "@/chat/pi/transcript";
import type { Reply, TurnAnswer } from "@/chat/turn-answer";
import { type BlockedReport } from "@/chat/child-agents/blocked-report";

export interface AgentTurnDiagnostics {
  assistantMessageCount: number;
  durationMs?: number | undefined;
  errorMessage?: string | undefined;
  eventId?: string | undefined;
  providerError?: unknown | undefined;
  modelId: string;
  outcome: "success" | "execution_failure" | "provider_error";
  reasoningLevel?: TurnReasoningLevel;
  stopReason?: string | undefined;
  toolCalls: string[];
  toolErrorCount: number;
  toolResultCount: number;
  usage?: AgentTurnUsage | undefined;
  usedPrimaryText: boolean;
}

export interface AgentRunResult {
  text: string;
  reply?: Reply;
  blocked?: BlockedReport;
  noReply?: NoReply;
  awaitingAnswer?: true;
  sandboxRef?: SandboxRef | undefined;
  piMessages?: PiMessage[] | undefined;
  diagnostics: AgentTurnDiagnostics;
}

export interface TurnResultInput {
  newMessages: unknown[];
  awaitingAnswer?: true | undefined;
  userInput: string;
  toolCalls: string[];
  sandboxRef?: SandboxRef | undefined;
  piMessages?: PiMessage[];
  durationMs?: number;
  generatedFileCount: number;
  shouldTrace: boolean;
  usage?: AgentTurnUsage | undefined;
  reasoningLevel: TurnReasoningLevel;
  assistantUserName?: string;
  modelId: string;
  answer?: TurnAnswer | "missing";
  missingAnswerError?: string;
}

type CutOffStopReason = "length" | "aborted";

export const CUT_OFF_ERRORS = {
  length: "The final text was cut off at the model's output length limit.",
  aborted: "The final text was cut off when the model request was aborted.",
} as const satisfies Record<CutOffStopReason, string>;

export function isCutOffStopReason(
  stopReason: string | undefined,
): stopReason is CutOffStopReason {
  return stopReason === "length" || stopReason === "aborted";
}

const awaitsAnswerSchema = z.looseObject({ awaits_answer: z.literal(true) });

export function asksPerson(messages: readonly unknown[]): boolean {
  return messages.some(
    (message) =>
      isToolResultMessage(message) &&
      !isToolResultError(message) &&
      awaitsAnswerSchema.safeParse(message.details).success,
  );
}
