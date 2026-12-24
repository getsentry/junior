import { normalizeSlackChannelId } from "@/chat/slack-format/ids";
import { parseSlackThreadId } from "@/chat/slack-format/message-context";

export type SlackEventChannelType = "channel" | "group" | "mpim" | "im";

type SlackChannelType =
  | "public_channel"
  | "private_channel"
  | "group_dm"
  | "direct_message"
  | "private_channel_or_group_dm";

export type SlackChannelVisibility = "public" | "private";

export interface SlackChannelContext {
  type: SlackChannelType;
  name?: string;
  topic?: string;
  description?: string;
  visibility?: SlackChannelVisibility;
  botUserId?: string;
}

function normalizeThreadName(
  type: SlackChannelType,
  channelName: string | undefined,
): string | undefined {
  const trimmed = channelName?.trim();
  if (!trimmed) return undefined;
  if (
    type === "public_channel" ||
    type === "private_channel" ||
    type === "private_channel_or_group_dm"
  ) {
    return trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  }
  return trimmed;
}

function typeFromSlackChannelType(
  channelType: SlackEventChannelType | undefined,
): SlackChannelType | undefined {
  if (channelType === "channel") return "public_channel";
  if (channelType === "group") return "private_channel";
  if (channelType === "mpim") return "group_dm";
  if (channelType === "im") return "direct_message";
  return undefined;
}

function typeFromChannelId(
  channelId: string | undefined,
  channelName: string | undefined,
): SlackChannelType | undefined {
  const normalized = normalizeSlackChannelId(channelId);
  if (!normalized) return undefined;
  if (normalized.startsWith("C")) return "public_channel";
  if (normalized.startsWith("D")) return "direct_message";
  if (normalized.startsWith("G")) {
    return channelName?.trim().startsWith("mpdm-")
      ? "group_dm"
      : "private_channel_or_group_dm";
  }
  return undefined;
}

function toSlackEventChannelType(
  channelType: string | undefined,
): SlackEventChannelType | undefined {
  if (
    channelType === "channel" ||
    channelType === "group" ||
    channelType === "mpim" ||
    channelType === "im"
  ) {
    return channelType;
  }
  return undefined;
}

export function threadVisibilityFromSlackChannelType(
  channelType: SlackEventChannelType | undefined,
): SlackChannelVisibility | undefined {
  if (!channelType) return undefined;
  return channelType === "channel" ? "public" : "private";
}

export function slackChannelTypeFromThreadInfo(info: {
  isChannel: boolean;
  isIm: boolean;
  isMpim: boolean;
  isPrivate: boolean;
}): SlackEventChannelType | undefined {
  if (info.isIm) return "im";
  if (info.isMpim) return "mpim";
  if (info.isPrivate) return "group";
  return info.isChannel ? "channel" : undefined;
}

export function resolveSlackChannelTypeFromMessage(
  message: unknown,
): SlackEventChannelType | undefined {
  const raw = (message as { raw?: unknown }).raw;
  if (!raw || typeof raw !== "object") {
    return undefined;
  }

  const channelType = (raw as Record<string, unknown>)["channel_type"];
  return typeof channelType === "string"
    ? toSlackEventChannelType(channelType.trim())
    : undefined;
}

export function resolveSlackChannelContext(input: {
  botUserId?: string | undefined;
  channelId?: string | undefined;
  channelName?: string | undefined;
  channelTopic?: string | undefined;
  channelDescription?: string | undefined;
  channelType?: SlackEventChannelType | undefined;
}): SlackChannelContext | undefined {
  const type =
    typeFromSlackChannelType(input.channelType) ??
    typeFromChannelId(input.channelId, input.channelName);
  if (!type) return undefined;

  const name = normalizeThreadName(type, input.channelName);
  const topic = input.channelTopic?.trim();
  const description = input.channelDescription?.trim();
  const visibility = threadVisibilityFromSlackChannelType(input.channelType);

  return {
    type,
    ...(name ? { name } : undefined),
    ...(topic ? { topic } : undefined),
    ...(description ? { description } : undefined),
    ...(visibility ? { visibility } : undefined),
    ...(input.botUserId ? { botUserId: input.botUserId } : undefined),
  };
}

export function resolveSlackChannelContextFromThreadId(input: {
  slackThreadId?: string;
  channelName?: string | undefined;
  visibility?: SlackChannelVisibility;
}): SlackChannelContext | undefined {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- reads the Slack-native Thread.id of an inbound message
  const slackThread = parseSlackThreadId(input.slackThreadId);
  const context = resolveSlackChannelContext({
    channelId: slackThread?.channelId,
    channelName: input.channelName,
  });
  if (!context || !input.visibility) {
    return context;
  }
  return {
    ...context,
    type:
      input.visibility === "private" && context.type === "public_channel"
        ? "private_channel"
        : context.type,
    visibility: input.visibility,
  };
}

export function formatSlackChannelTypeLabel(type: SlackChannelType): string {
  if (type === "public_channel") return "Public Channel";
  if (type === "private_channel") return "Private Channel";
  if (type === "group_dm") return "Group DM";
  if (type === "direct_message") return "Direct Message";
  return "Private Channel or Group DM";
}

export function formatSlackChannelContextLabel(
  context: SlackChannelContext | undefined,
): string | undefined {
  if (!context) return undefined;
  return context.name ?? formatSlackChannelTypeLabel(context.type);
}

export function formatSlackChannelRedactedLabel(
  context: SlackChannelContext | undefined,
): string | undefined {
  if (!context) return undefined;
  return formatSlackChannelTypeLabel(context.type);
}
