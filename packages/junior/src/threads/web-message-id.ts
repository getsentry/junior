const WEB_MESSAGE_ID_PREFIX = "api-msg:";

export async function webMessageId(args: {
  threadId: string;
  idempotencyKey: string;
}): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${args.threadId}\u0000${args.idempotencyKey}`),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${WEB_MESSAGE_ID_PREFIX}${hex.slice(0, 24)}`;
}

export function isWebMessageId(messageId: string): boolean {
  return messageId.startsWith(WEB_MESSAGE_ID_PREFIX);
}
