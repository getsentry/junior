import type { Message, Thread as SlackThread } from "chat";
import { getSlackErrorObservabilityAttributes } from "@/chat/slack/errors";
import { normalizeSlackEmojiName } from "@/chat/slack/emoji";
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

/** Controls the automatic Slack processing reaction lifecycle for one message. */
export interface ProcessingReaction {
  complete: () => Promise<void>;
  keep: () => void;
  stop: () => Promise<void>;
}

const noProcessingReaction: ProcessingReaction = {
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
    normalizeSlackEmojiName(value) === app.config.slack.processingReactionEmoji
  );
}

// The processing reaction is best-effort UI. A deleted message or the
// deliberately short ingress deadline is not actionable, so log a warning;
// capture every other Slack failure.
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

/** Return true when a Slack reaction tool invocation keeps the processing reaction. */
export function shouldKeepProcessingReactionForToolInvocation(
  app: Pick<AppContext, "config">,
  input: TurnToolInvocation,
): boolean {
  return (
    input.toolName === "addReaction" &&
    isProcessingReactionEmoji(app, input.params["emoji"])
  );
}

/** Start Junior's automatic Slack processing reaction for one inbound message. */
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

/** Start Junior's automatic Slack processing reaction for a known Slack message. */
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
    // After keep(), the processing reaction is the result that the person
    // asked for, so the Turn adds no completed emoji.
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

/**
 * How a Turn ended for the processing reaction on its request message: a
 * completed Turn swaps it for the completed reaction, and a failed or
 * stopped Turn removes it.
 */
export type ProcessingReactionOutcome = "completed" | "stopped";

/**
 * Settles the processing reaction on one Slack message for how its Turn
 * ended. Slack failures are logged, not thrown: the reaction is optional UI.
 */
export async function settleProcessingReaction(
  app: Pick<AppContext, "config">,
  args: {
    channelId: string;
    timestamp: SlackMessageTs;
    outcome: ProcessingReactionOutcome;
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
  // Added even when the removal failed: a reaction-only Turn still shows
  // that it is done.
  try {
    await addReactionToMessage(app, {
      channelId: args.channelId,
      timestamp: args.timestamp,
      emoji: app.config.slack.completedReactionEmoji,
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
