import type { Message, Thread as SlackThread } from "chat";
import { toOptionalString } from "@/chat/coerce";
import { isDmChannel, normalizeSlackChannelId } from "@/chat/slack/client";
import { getWorkspaceTeamId } from "@/chat/slack/workspace-context";
import { isSlackTeamId } from "@/chat/slack/ids";
import {
  readSlackRawMessageContext,
  resolveSlackChannelIdFromMessage,
} from "@/chat/slack/context";
import {
  parseSlackMessageTs,
  type SlackMessageTs,
} from "@/chat/slack/timestamp";

function toSlackTeamId(value: unknown): string | undefined {
  const candidate = toOptionalString(value);
  return candidate && isSlackTeamId(candidate) ? candidate : undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readOptionalStringField(
  value: SlackThread | Message,
  key: string,
): string | undefined {
  if (!(key in value)) {
    return undefined;
  }
  return toOptionalString(value[key as keyof typeof value]);
}

interface StripLeadingBotMentionOptions {
  botUserId?: string | undefined;
  botUserName: string;
  stripLeadingSlackMentionToken?: boolean;
}

export function stripLeadingBotMention(
  text: string,
  options: StripLeadingBotMentionOptions,
): string {
  if (!text.trim()) return text;

  let next = text;
  if (options.stripLeadingSlackMentionToken) {
    if (options.botUserId) {
      const botUserId = escapeRegExp(options.botUserId);
      const mentionByBotUserIdRe = new RegExp(
        `^\\s*(?:<@${botUserId}(?:\\|[^>]+)?>|@${botUserId})[\\s,:-]*`,
        "i",
      );
      next = next.replace(mentionByBotUserIdRe, "").trim();
    } else {
      next = next.replace(/^\s*<@[^>]+>[\s,:-]*/, "").trim();
    }
  }

  const mentionByNameRe = new RegExp(
    `^\\s*@${escapeRegExp(options.botUserName)}\\b[\\s,:-]*`,
    "i",
  );
  next = next.replace(mentionByNameRe, "").trim();

  const mentionByLabeledEntityRe = new RegExp(
    `^\\s*<@[^>|]+\\|${escapeRegExp(options.botUserName)}>[\\s,:-]*`,
    "i",
  );
  next = next.replace(mentionByLabeledEntityRe, "").trim();

  return next;
}

export function getSlackThreadId(
  slackThread: SlackThread,
  _message: Message,
): string | undefined {
  return toOptionalString(slackThread.id);
}

export function getRunId(
  slackThread: SlackThread,
  message: Message,
): string | undefined {
  return (
    readOptionalStringField(slackThread, "runId") ??
    readOptionalStringField(message, "runId")
  );
}

export function getChannelId(
  slackThread: SlackThread,
  message: Message,
): string | undefined {
  return (
    normalizeSlackChannelId(toOptionalString(slackThread.channelId)) ??
    resolveSlackChannelIdFromMessage(message)
  );
}

export function getSlackThreadTs(message: Message): SlackMessageTs | undefined {
  const rawContext = readSlackRawMessageContext(message);
  return rawContext?.threadTs ?? rawContext?.messageTs;
}

export function getAssistantThreadContext(
  message: Message,
): { channelId: string; threadTs: string } | undefined {
  const rawContext = readSlackRawMessageContext(message);
  const channelId = rawContext?.channelId;
  if (channelId) {
    const threadTs = isDmChannel(channelId)
      ? rawContext.threadTs
      : (rawContext.threadTs ?? rawContext.messageTs);
    if (threadTs) {
      return { channelId, threadTs };
    }
  }
  return undefined;
}

export function getMessageTs(message: Message): SlackMessageTs | undefined {
  const directTs = readOptionalStringField(message, "ts");
  const parsedDirectTs = parseSlackMessageTs(directTs);
  if (parsedDirectTs) {
    return parsedDirectTs;
  }

  const rawContext = readSlackRawMessageContext(message);
  if (!rawContext) {
    return undefined;
  }

  const candidates = [rawContext.messageTs, rawContext.nestedMessageTs];
  for (const candidate of candidates) {
    const ts = parseSlackMessageTs(candidate);
    if (ts) {
      return ts;
    }
  }
  return undefined;
}

export function getTeamId(message: Message): string | undefined {
  const rawContext = readSlackRawMessageContext(message);
  if (!rawContext) {
    return undefined;
  }

  return (
    toSlackTeamId(rawContext.teamId) ??
    toSlackTeamId(getWorkspaceTeamId()) ??
    toSlackTeamId(rawContext.authorTeamId)
  );
}
