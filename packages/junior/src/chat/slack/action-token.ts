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

const rawMessageSchema = z.record(z.string(), z.unknown());

export type SlackActionToken = z.output<typeof slackActionTokenSchema>;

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

export type SlackActionTokenOwner = {
  conversationId: string;
  inboundMessageId: string;
};

function tokenContext(owner: SlackActionTokenOwner): string {
  return `slack_action_token:${owner.conversationId}:${owner.inboundMessageId}`;
}

export function sealSlackActionToken(
  app: Pick<AppContext, "config">,
  owner: SlackActionTokenOwner,
  token: SlackActionToken,
): string {
  return encryptSecret(app, token, tokenContext(owner));
}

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

export function withSlackActionToken<T extends { raw: unknown }>(
  message: T,
  token: SlackActionToken | undefined,
): T {
  const raw = rawMessageSchema.safeParse(message.raw);
  if (!token || !raw.success) return message;
  return { ...message, raw: { ...raw.data, action_token: token } };
}

export function withoutSlackActionToken<T extends { raw: unknown }>(
  message: T,
): T {
  const raw = rawMessageSchema.safeParse(message.raw);
  if (!raw.success || !("action_token" in raw.data)) return message;
  const { action_token: _token, ...rest } = raw.data;
  return { ...message, raw: rest };
}
