import * as z from "zod";
import {
  isToolResultError,
  isToolResultMessage,
  normalizeToolNameFromResult,
} from "@/chat/pi/transcript";

export const NO_REPLY_TOOL_NAME = "noReply";

const noReplySchema = z.object({
  note: z.string().trim().min(1).optional(),
});

export type NoReply = z.output<typeof noReplySchema>;

export function readNoReply(messages: readonly unknown[]): NoReply | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      !isToolResultMessage(message) ||
      isToolResultError(message) ||
      normalizeToolNameFromResult(message) !== NO_REPLY_TOOL_NAME
    ) {
      continue;
    }
    const parsed = noReplySchema.safeParse(message.details);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return undefined;
}

const LEGACY_NO_REPLY_MARKERS: readonly string[] = [
  "[[NO_REPLY]]",
  "[[QUIET]]",
];

export function isLegacyNoReplyMarker(text: string): boolean {
  return LEGACY_NO_REPLY_MARKERS.includes(text.trim());
}

export function findLegacyNoReplyMarker(text: string): string | undefined {
  return LEGACY_NO_REPLY_MARKERS.find((marker) => text.includes(marker));
}
