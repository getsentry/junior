// The Slack `action_token` of a core input. Main reads it from the message
// that its run follows. A core step runs later, so ingress stores it in the
// input's payload as ciphertext bound to that input, and only a step of the
// Turn that holds the input opens it (policies/security.md, Blast radius).
import type { AppContext } from "@/app/context-types";
import {
  decryptSecret,
  encryptSecret,
  UnreadableSecretError,
} from "@/chat/encryption/secret";
import {
  readSlackActionToken,
  type SlackActionToken,
} from "@/chat/slack/action-token";

/** The inbox row that a token belongs to: its unique key. */
type InputKey = { conversationId: string; idempotencyKey: string };

function tokenContext({ conversationId, idempotencyKey }: InputKey): string {
  return `junior_turn_inbox:${conversationId}:${idempotencyKey}:slack_action_token`;
}

/** Encrypts a Slack message's action token for its input, if it has one. */
export function sealSlackActionToken(
  app: Pick<AppContext, "config">,
  input: InputKey,
  message: unknown,
): string | undefined {
  const token = readSlackActionToken(message);
  return token ? encryptSecret(app, token, tokenContext(input)) : undefined;
}

/**
 * Opens an input's sealed action token. A token that no configured key opens
 * is missing, so main's tool stays disabled.
 */
export function openSlackActionToken(
  app: Pick<AppContext, "config">,
  input: InputKey,
  sealed: string,
): SlackActionToken | undefined {
  try {
    const { text } = decryptSecret(app, sealed, tokenContext(input));
    return readSlackActionToken({ raw: { action_token: text } });
  } catch (error) {
    if (error instanceof UnreadableSecretError) return undefined;
    throw error;
  }
}
