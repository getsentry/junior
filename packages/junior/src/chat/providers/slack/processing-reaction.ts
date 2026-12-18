import type { Message, Thread as SlackThread } from "chat";
import { getSlackErrorObservabilityAttributes } from "@/chat/slack/errors";
import { normalizeEmojiName } from "@/chat/emoji";
import {
  addReactionToMessage,
  removeReactionFromMessage,
} from "@/chat/slack/outbound";
import { getChannelId, getMessageTs } from "@/chat/runtime/slack-message";
import type { TurnToolInvocation } from "@/chat/runtime/turn-input";
import type { SlackMessageTs } from "@/chat/slack/timestamp";
import { logException, logWarn } from "@/chat/logging";
import { isSlackRequestTimeout, SlackActionError } from "@/chat/slack/client";
import type { AppContext } from "@/app/context-types";

export interface ProcessingReaction {
  complete: () => Promise<void>;
  keep: () => void;
  stop: () => Promise<void>;
}

export const noProcessingReaction: ProcessingReaction = {
  complete: async () => undefined,
  keep: () => undefined,
  stop: async () => undefined,
};

function isProcessingReactionEmoji(
  app: Pick<AppContext, "config">,
  value: unknown,
): boolean {
  return (
    typeof value === "string" &&
    normalizeEmojiName(value) === app.config.slack.processingReactionEmoji
  );
}

function logProcessingReactionFailure(
  error: unknown,
  eventName:
    | "slack.processing.reaction_add.failed"
    | "slack.processing.reaction_remove.failed"
    | "slack.processing.reaction_complete.failed",
  attributes: Record<string, string>,
): void {
  const logAttributes = {
    ...attributes,
    ...getSlackErrorObservabilityAttributes(error),
  };
  if (
    (error instanceof SlackActionError &&
      error.apiError === "message_not_found") ||
    isSlackRequestTimeout(error)
  ) {
    logWarn(eventName, logAttributes);
    return;
  }
  logException(error, eventName, logAttributes);
}

export function shouldKeepProcessingReactionForToolInvocation(
  app: Pick<AppContext, "config">,
  input: TurnToolInvocation,
): boolean {
  return (
    input.toolName === "addReaction" &&
    isProcessingReactionEmoji(app, input.params["emoji"])
  );
}

export async function startProcessingReaction(
  app: Pick<AppContext, "config">,
  args: {
    message: Message;
    slackThread: SlackThread;
    timeoutMs?: number;
  },
): Promise<ProcessingReaction> {
  if (args.message.author.isMe) {
    return noProcessingReaction;
  }

  const channelId = getChannelId(args.slackThread, args.message);
  const messageTs = getMessageTs(args.message);
  if (!channelId || !messageTs) {
    return noProcessingReaction;
  }

  return startProcessingReactionForMessage(app, {
    channelId,
    timestamp: messageTs,
    timeoutMs: args.timeoutMs,
  });
}

export async function startProcessingReactionForMessage(
  app: Pick<AppContext, "config">,
  args: {
    channelId: string;
    timestamp: SlackMessageTs;
    timeoutMs?: number | undefined;
  },
): Promise<ProcessingReaction> {
  try {
    await addReactionToMessage(app, {
      channelId: args.channelId,
      timestamp: args.timestamp,
      emoji: app.config.slack.processingReactionEmoji,
      timeoutMs: args.timeoutMs,
    });
  } catch (error) {
    logProcessingReactionFailure(
      error,
      "slack.processing.reaction_add.failed",
      {
        "app.slack.action": "reactions.add",
        "messaging.message.id": args.timestamp,
      },
    );
    return noProcessingReaction;
  }

  let shouldRemove = true;
  const message = { channelId: args.channelId, timestamp: args.timestamp };
  return {
    complete: async () => {
      if (shouldRemove) {
        await settleProcessingReaction(app, {
          ...message,
          outcome: "completed",
        });
      }
    },
    keep: () => {
      shouldRemove = false;
    },
    stop: async () => {
      if (shouldRemove) {
        await settleProcessingReaction(app, { ...message, outcome: "stopped" });
      }
    },
  };
}

export type ProcessingReactionOutcome = "completed" | "stopped";

export async function settleProcessingReaction(
  app: Pick<AppContext, "config">,
  args: {
    channelId: string;
    timestamp: SlackMessageTs;
    outcome: ProcessingReactionOutcome;
    completedEmoji?: string | undefined;
  },
): Promise<void> {
  try {
    await removeReactionFromMessage(app, {
      channelId: args.channelId,
      timestamp: args.timestamp,
      emoji: app.config.slack.processingReactionEmoji,
    });
  } catch (error) {
    logProcessingReactionFailure(
      error,
      "slack.processing.reaction_remove.failed",
      {
        "app.slack.action": "reactions.remove",
        "messaging.message.id": args.timestamp,
      },
    );
  }
  if (args.outcome !== "completed") {
    return;
  }
  try {
    await addReactionToMessage(app, {
      channelId: args.channelId,
      timestamp: args.timestamp,
      emoji: args.completedEmoji ?? app.config.slack.completedReactionEmoji,
    });
  } catch (error) {
    logProcessingReactionFailure(
      error,
      "slack.processing.reaction_complete.failed",
      {
        "app.slack.action": "reactions.add",
        "messaging.message.id": args.timestamp,
      },
    );
  }
}
