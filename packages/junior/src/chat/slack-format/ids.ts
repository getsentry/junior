import * as z from "zod";
import { parseSlackMessageTs } from "@/chat/slack-format/timestamp";

export const slackChannelIdSchema = z
  .string()
  .regex(/^[CDG][A-Z0-9]+$/)
  .brand<"SlackChannelId">();

export const slackTeamIdSchema = z
  .string()
  .regex(/^T[A-Z0-9]+$/)
  .brand<"SlackTeamId">();

export const slackUserIdSchema = z
  .string()
  .regex(/^[UW][A-Z0-9]+$/)
  .brand<"SlackUserId">();

export const slackBotIdSchema = z
  .string()
  .regex(/^B[A-Z0-9]+$/)
  .brand<"SlackBotId">();

export type SlackBotId = z.output<typeof slackBotIdSchema>;
export type SlackChannelId = z.output<typeof slackChannelIdSchema>;
export type SlackTeamId = z.output<typeof slackTeamIdSchema>;
export type SlackUserId = z.output<typeof slackUserIdSchema>;

const SLACK_CHANNEL_MENTION_RE = /^<#([CDG][A-Z0-9]+)(?:\|[^>]*)?>$/;

function slackChannelReferenceCandidate(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("slack:")) {
    return trimmed;
  }

  const parts = trimmed.split(":");
  if (parts.length === 2) {
    return parts[1]?.trim() ?? "";
  }
  if (parts.length === 3 && parseSlackMessageTs(parts[2])) {
    return parts[1]?.trim() ?? "";
  }
  return "";
}

export function parseSlackChannelId(
  value: unknown,
): SlackChannelId | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = slackChannelIdSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : undefined;
}

export function parseSlackChannelReferenceId(
  value: unknown,
): SlackChannelId | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const mentionMatch = SLACK_CHANNEL_MENTION_RE.exec(trimmed);
  if (mentionMatch?.[1]) {
    return parseSlackChannelId(mentionMatch[1]);
  }
  return parseSlackChannelId(slackChannelReferenceCandidate(trimmed));
}

export function parseSlackTeamId(value: unknown): SlackTeamId | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = slackTeamIdSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : undefined;
}

export function parseSlackUserId(value: unknown): SlackUserId | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = slackUserIdSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : undefined;
}

export function isSlackTeamId(value: string): value is SlackTeamId {
  return value === value.trim() && slackTeamIdSchema.safeParse(value).success;
}

export function normalizeSlackChannelId(
  channelId: string | undefined,
): SlackChannelId | undefined {
  return parseSlackChannelReferenceId(channelId);
}

export function isDmChannel(channelId: string): boolean {
  const normalized = normalizeSlackChannelId(channelId);
  return Boolean(normalized && normalized.startsWith("D"));
}

export function isThreadScopedChannel(channelId: string | undefined): boolean {
  const normalized = normalizeSlackChannelId(channelId);
  if (!normalized) return false;
  return (
    normalized.startsWith("C") ||
    normalized.startsWith("G") ||
    normalized.startsWith("D")
  );
}

export function isThreadChannel(channelId: string | undefined): boolean {
  const normalized = normalizeSlackChannelId(channelId);
  if (!normalized) return false;
  return normalized.startsWith("C") || normalized.startsWith("G");
}
