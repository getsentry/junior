import type { McpAuthorizationContext } from "@/chat/mcp/tool-manager";

const MAX_AUTH_REQUEST_LENGTH = 200;

function formatAuthRequest(requestText: string): string | undefined {
  const normalized = requestText.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return undefined;
  }
  const bounded =
    normalized.length > MAX_AUTH_REQUEST_LENGTH
      ? `${normalized.slice(0, MAX_AUTH_REQUEST_LENGTH - 1).trimEnd()}…`
      : normalized;
  // oxlint-disable-next-line junior/no-prompt-text-escapes
  return bounded
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function describeAuthorizationReason(
  context?: McpAuthorizationContext,
): string | undefined {
  const intent = context?.intent?.trim();
  if (intent) {
    return intent;
  }
  return context?.toolName ? `calling \`${context.toolName}\`` : undefined;
}

export function buildAuthPauseResponse(
  slackUserId: string | undefined,
  providerDisplayName: string,
  requestText?: string,
): string {
  const mention = slackUserId ? `<@${slackUserId}> ` : "";
  const request = requestText ? formatAuthRequest(requestText) : undefined;
  const notice = `${mention}I need access to your ${providerDisplayName} account to continue. I sent you a private link.`;
  return request ? `${notice}\n\n*Why:* ${request}` : notice;
}
