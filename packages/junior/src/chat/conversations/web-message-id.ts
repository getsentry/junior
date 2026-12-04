const WEB_MESSAGE_ID_PREFIX = "api-msg:";

/**
 * Build the retry-stable Message id shared by web ingress and browser sends.
 * Keep the existing hash and prefix so retries still address stored Messages.
 */
export async function webMessageId(args: {
  conversationId: string;
  idempotencyKey: string;
}): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      `${args.conversationId}\u0000${args.idempotencyKey}`,
    ),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${WEB_MESSAGE_ID_PREFIX}${hex.slice(0, 24)}`;
}

/** Whether a Message id is a web Message's, as `webMessageId` builds it. */
export function isWebMessageId(messageId: string): boolean {
  return messageId.startsWith(WEB_MESSAGE_ID_PREFIX);
}
