import type { Message, Thread as SlackThread } from "chat";
import { toOptionalString } from "@/chat/coerce";
import { isDmChannel, normalizeSlackConversationId } from "@/chat/slack/client";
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
  /** The bot name, as in `@name` or `<@U123|name>`. */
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
    normalizeSlackConversationId(toOptionalString(slackThread.channelId)) ??
    resolveSlackChannelIdFromMessage(message)
  );
}

/**
 * Read the Slack thread timestamp from the raw Slack event of a message:
 * `thread_ts`, or `ts` for a thread root. Do not parse `Thread.id` or
 * `Message.threadId`: a top-level dispatched post has a channel-level id with
 * no timestamp, and the raw event is the Slack source of truth.
 */
export function getSlackThreadTs(message: Message): SlackMessageTs | undefined {
  const rawContext = readSlackRawMessageContext(message);
  return rawContext?.threadTs ?? rawContext?.messageTs;
}

/**
 * Resolve Slack assistant-thread API context for the current turn.
 *
 * Slack assistant-thread methods must use the live inbound thread context
 * Slack provided on the current message. Slack's assistant utilities build
 * `setStatus`/`setTitle` from `message.channel` plus `message.thread_ts ?? message.ts`
 * for non-DM message events, while `message.im` still requires an explicit
 * `thread_ts`. Do not synthesize assistant-thread roots from persisted state.
 */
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

/** Resolve the native Slack timestamp for a message that can target Slack APIs. */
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

/** Resolve the Slack workspace/team id from the raw inbound message payload. */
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
