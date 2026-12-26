import * as z from "zod";
import { isToolResultError, isToolResultMessage } from "@/chat/pi/transcript";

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
