import type { Message, StateAdapter, Thread as SlackThread } from "chat";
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

interface ProcessingReactionTarget {
  channelId: string;
  timestamp: SlackMessageTs;
}

// Ingress adds the processing reaction before it saves a mention, so the
// person sees it at once. The receipt tells the Turn that the reaction is on
// the message, so the Turn takes it over without a second `reactions.add`.
// The mailbox record stays unchanged, so workers of an older deploy still
// read it.
const PROCESSING_REACTION_RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;

/** The state key that marks a processing reaction that ingress added. */
export function processingReactionReceiptKey(args: {
  channelId: string;
  teamId: string;
  timestamp: string;
}): string {
  return `junior:slack:processing-reaction:${args.teamId}:${args.channelId}:${args.timestamp}`;
}

function getProcessingReactionTarget(args: {
  message: Message;
  slackThread: SlackThread;
}): ProcessingReactionTarget | undefined {
  if (args.message.author.isMe) {
    return undefined;
  }
  const channelId = getChannelId(args.slackThread, args.message);
  const timestamp = getMessageTs(args.message);
  return channelId && timestamp ? { channelId, timestamp } : undefined;
}

// A receipt only saves one Slack call. When it cannot be read or written, the
// Turn adds the reaction itself.
function logReceiptFailure(
  error: unknown,
  target: ProcessingReactionTarget,
): void {
  logException(error, "slack.processing.reaction_receipt.failed", {
    "messaging.message.id": target.timestamp,
  });
}

async function addProcessingReaction(
  app: Pick<AppContext, "config">,
  target: ProcessingReactionTarget & { timeoutMs?: number | undefined },
): Promise<boolean> {
  try {
    await addReactionToMessage(app, {
      channelId: target.channelId,
      timestamp: target.timestamp,
      emoji: app.config.slack.processingReactionEmoji,
      timeoutMs: target.timeoutMs,
    });
    return true;
  } catch (error) {
    logProcessingReactionFailure(
      error,
      "slack.processing.reaction_add.failed",
      {
        "app.slack.action": "reactions.add",
        "messaging.message.id": target.timestamp,
      },
    );
    return false;
  }
}

/**
 * Add Junior's processing reaction when ingress receives a mention, and save
 * a receipt so the Turn can take the reaction over.
 */
export async function startProcessingReaction(
  app: Pick<AppContext, "config">,
  args: {
    message: Message;
    state: StateAdapter;
    teamId: string;
    slackThread: SlackThread;
    timeoutMs?: number;
  },
): Promise<ProcessingReaction> {
  const target = getProcessingReactionTarget(args);
  if (
    !target ||
    !(await addProcessingReaction(app, {
      ...target,
      timeoutMs: args.timeoutMs,
    }))
  ) {
    return noProcessingReaction;
  }

  const key = processingReactionReceiptKey({ ...target, teamId: args.teamId });
  try {
    await args.state.set(key, true, PROCESSING_REACTION_RECEIPT_TTL_MS);
  } catch (error) {
    logReceiptFailure(error, target);
  }
  return deleteReceiptOnStop(controlProcessingReaction(app, target), {
    key,
    state: args.state,
    target,
  });
}

// A stopped attempt removes the reaction, so its receipt must go first. A
// receipt left behind would make a retried Turn skip `reactions.add`.
function deleteReceiptOnStop(
  reaction: ProcessingReaction,
  receipt: {
    key: string;
    state: StateAdapter;
    target: ProcessingReactionTarget;
  },
): ProcessingReaction {
  return {
    ...reaction,
    stop: async () => {
      try {
        await receipt.state.delete(receipt.key);
      } catch (error) {
        logReceiptFailure(error, receipt.target);
      }
      await reaction.stop();
    },
  };
}

/**
 * Take over the processing reaction that ingress added to one message, or add
 * it when ingress did not.
 */
export async function takeOverProcessingReaction(
  app: Pick<AppContext, "config">,
  args: {
    message: Message;
    state: StateAdapter;
    teamId: string;
    slackThread: SlackThread;
  },
): Promise<ProcessingReaction> {
  const target = getProcessingReactionTarget(args);
  if (!target) {
    return noProcessingReaction;
  }

  // Take the receipt once. A retried Turn removed the reaction when the first
  // attempt stopped, so it must add the reaction again. A receipt that could
  // not be read or deleted is not taken: this Turn adds the reaction and
  // deletes the receipt again when it stops.
  const key = processingReactionReceiptKey({ ...target, teamId: args.teamId });
  let taken = false;
  try {
    if ((await args.state.get(key)) !== null) {
      await args.state.delete(key);
      taken = true;
    }
  } catch (error) {
    logReceiptFailure(error, target);
  }
  if (taken) {
    return controlProcessingReaction(app, target);
  }
  return deleteReceiptOnStop(
    await startProcessingReactionForMessage(app, target),
    { key, state: args.state, target },
  );
}

/** Start Junior's automatic Slack processing reaction for a known Slack message. */
export async function startProcessingReactionForMessage(
  app: Pick<AppContext, "config">,
  args: ProcessingReactionTarget & { timeoutMs?: number | undefined },
): Promise<ProcessingReaction> {
  return (await addProcessingReaction(app, args))
    ? controlProcessingReaction(app, args)
    : noProcessingReaction;
}

function controlProcessingReaction(
  app: Pick<AppContext, "config">,
  args: ProcessingReactionTarget,
): ProcessingReaction {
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
