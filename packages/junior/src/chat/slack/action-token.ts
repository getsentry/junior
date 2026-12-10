import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  decryptSecret,
  encryptSecret,
  UnreadableSecretError,
} from "@/chat/encryption/secret";

const slackActionTokenSchema = z
  .string()
  .trim()
  .min(1)
  .brand<"SlackActionToken">();

const slackMessageEnvelopeSchema = z.object({
  raw: z
    .object({
      action_token: z.unknown().optional(),
    })
    .optional(),
});

// The Slack event fields of a serialized message.
const rawMessageSchema = z.record(z.string(), z.unknown());

export type SlackActionToken = z.output<typeof slackActionTokenSchema>;

/** Parse the ephemeral search token from an untrusted Slack message envelope. */
export function readSlackActionToken(
  message: unknown,
): SlackActionToken | undefined {
  const envelope = slackMessageEnvelopeSchema.safeParse(message);
  if (!envelope.success) {
    return undefined;
  }
  const token = slackActionTokenSchema.safeParse(
    envelope.data.raw?.action_token,
  );
  return token.success ? token.data : undefined;
}

/**
 * The record that a sealed token belongs to: a Slack message's mailbox id in
 * its Conversation. Core's input for the message has the same key.
 */
export type SlackActionTokenOwner = {
  conversationId: string;
  inboundMessageId: string;
};

// Junior stores the token only as ciphertext bound to its message, and opens
// it only where a run of that message reads it (policies/security.md, Blast
// radius).
function tokenContext(owner: SlackActionTokenOwner): string {
  return `slack_action_token:${owner.conversationId}:${owner.inboundMessageId}`;
}

/** Encrypts a Slack message's action token for the message. */
export function sealSlackActionToken(
  app: Pick<AppContext, "config">,
  owner: SlackActionTokenOwner,
  token: SlackActionToken,
): string {
  return encryptSecret(app, token, tokenContext(owner));
}

/**
 * Opens a message's sealed action token. A token that no configured key
 * opens is missing, so the search tool stays disabled.
 */
export function openSlackActionToken(
  app: Pick<AppContext, "config">,
  owner: SlackActionTokenOwner,
  sealed: string,
): SlackActionToken | undefined {
  try {
    const { text } = decryptSecret(app, sealed, tokenContext(owner));
    const token = slackActionTokenSchema.safeParse(text);
    return token.success ? token.data : undefined;
  } catch (error) {
    if (error instanceof UnreadableSecretError) return undefined;
    throw error;
  }
}

/** A serialized Slack message with `raw.action_token` set to `token`. */
export function withSlackActionToken<T extends { raw: unknown }>(
  message: T,
  token: SlackActionToken | undefined,
): T {
  const raw = rawMessageSchema.safeParse(message.raw);
  if (!token || !raw.success) return message;
  return { ...message, raw: { ...raw.data, action_token: token } };
}

/** A serialized Slack message without `raw.action_token`. */
export function withoutSlackActionToken<T extends { raw: unknown }>(
  message: T,
): T {
  const raw = rawMessageSchema.safeParse(message.raw);
  if (!raw.success || !("action_token" in raw.data)) return message;
  const { action_token: _token, ...rest } = raw.data;
  return { ...message, raw: rest };
}
