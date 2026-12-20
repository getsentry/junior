import * as z from "zod";

export const NO_REPLY_TOOL_NAME = "noReply";

const noReplySchema = z.object({
  note: z.string().trim().min(1).optional(),
});

export type NoReply = z.output<typeof noReplySchema>;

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
