import { renderEmptyTag } from "@sentry/junior-plugin-api";
import {
  estimateTextTokens,
  textCharsForTokens,
} from "@/chat/pi/token-estimate";

export function truncateToTokens(text: string, maxTokens: number): string {
  const tokenCount = estimateTextTokens(text);
  if (tokenCount <= maxTokens) {
    return text;
  }
  const maxChars = textCharsForTokens(maxTokens);
  const omittedTokens = Math.max(1, tokenCount - maxTokens);
  const marker = renderEmptyTag("truncated", {
    omitted_approx_tokens: omittedTokens,
  });
  if (maxChars <= marker.length) {
    return marker;
  }
  const availableChars = maxChars - marker.length;
  const prefixChars = Math.floor(availableChars / 2);
  const suffixChars = availableChars - prefixChars;
  return `${text.slice(0, prefixChars)}${marker}${text.slice(-suffixChars)}`;
}
