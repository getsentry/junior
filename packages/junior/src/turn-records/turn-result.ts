import * as z from "zod";
import type { PiMessage } from "@/core/model/pi-messages";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";
import type { AgentTurnUsage } from "@/usage";
import type { SandboxRef } from "@/chat/sandbox/ref";
import { isToolResultError, isToolResultMessage } from "@/chat/pi/transcript";
import type { TurnAnswer } from "@/chat/turn-answer";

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

const awaitsAnswerSchema = z.looseObject({ awaits_answer: z.literal(true) });

export function asksPerson(messages: readonly unknown[]): boolean {
  return messages.some(
    (message) =>
      isToolResultMessage(message) &&
      !isToolResultError(message) &&
      awaitsAnswerSchema.safeParse(message.details).success,
  );
}
