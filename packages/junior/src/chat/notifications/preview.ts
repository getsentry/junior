import { markdownPlainText } from "@sentry/junior-plugin-api";

const PREVIEW_MAX_CHARS = 180;

export function notificationPreview(text: string): string {
  const plain = markdownPlainText(text, { proseOnly: true });
  return plain.length > PREVIEW_MAX_CHARS
    ? `${plain.slice(0, PREVIEW_MAX_CHARS - 1).trimEnd()}…`
    : plain;
}
