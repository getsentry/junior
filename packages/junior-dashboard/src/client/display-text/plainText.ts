import type { ActorIdentity } from "@sentry/junior/api/schema";
import { markdownPlainText } from "@sentry/junior-plugin-api";

import { plainTextTokens } from "./mentions";
import { SLACK_LINK_RE } from "./links";

export function displayPlainText(
  text: string,
  mentions: readonly ActorIdentity[] = [],
): string {
  return plainTextTokens(stripMarkdown(text), mentions);
}

function stripMarkdown(text: string): string {
  return markdownPlainText(
    text.replace(SLACK_LINK_RE, (_, url: string, label?: string) =>
      label?.trim() ? label.trim() : url,
    ),
  );
}
