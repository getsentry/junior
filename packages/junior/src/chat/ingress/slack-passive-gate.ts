import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import type { Message, StateAdapter } from "chat";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { projectConversationMessages } from "@/chat/conversations/message-projection";
import { hasOpenQuestionForUser } from "@/chat/inbox-items/actions";
import { getMessageAuthorIdentityId } from "@/chat/services/message-actor-identity";
import { SubscribedReplyReason } from "@/chat/services/subscribed-decision";
import type { ConversationMessage } from "@/chat/state/conversation";
import type { InboundMessage } from "@/chat/task-execution/state";
import { parseSlackMetadata } from "@/chat/task-execution/slack-metadata";
import { getConversationWorkState } from "@/chat/task-execution/store";

/**
 * Why the passive gate kept a subscribed-thread message from the reply
 * router. The gate runs before the model, because a model alone cannot tell
 * well whether a person writes to Junior or to a teammate.
 */
export const PassiveGateSkip = {
  BotAuthor: "bot_author",
  NotEngaged: "not_engaged",
  FloorTaken: "floor_taken",
} as const;

export type PassiveGateSkip =
  (typeof PassiveGateSkip)[keyof typeof PassiveGateSkip];

/** The author of the message that the gate checks. */
interface PassiveGateAuthor {
  identityId?: string | undefined;
  userId: string;
}

// "junior is down" talks about Junior, so verbs count only with "you".
const REQUEST_WORDS =
  "(?:can|could|would|will)\\s+you|please|pls|what|why|how|when|where|who|which";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Return whether a thread message opens with `!!` or addresses Junior by its
 * bot name, such as "junior, can you...". A sentence about Junior, such as
 * "junior is down", is not an address.
 */
function opensWithBotAddress(text: string, botUserName: string): boolean {
  if (/^\s*!!/.test(text)) return true;
  const name = escapeRegExp(botUserName);
  return new RegExp(
    `^\\s*(?:(?:hey|hi|yo|ok|okay)[\\s,]+)?@?${name}(?:\\s*[,:!]|\\s+(?:${REQUEST_WORDS})\\b)`,
    "i",
  ).test(text);
}

function isSameAuthor(
  author: PassiveGateAuthor,
  other: { identityId?: string | undefined; userId?: string | undefined },
): boolean {
  if (author.identityId && other.identityId) {
    return author.identityId === other.identityId;
  }
  return other.userId === author.userId;
}

function messageAuthor(message: ConversationMessage) {
  return {
    identityId: message.authorIdentityId,
    userId: message.author?.userId,
  };
}

/** A person's message that Junior replied to, or that mentioned Junior. */
function isTurnInput(message: ConversationMessage): boolean {
  return (
    message.role === "user" &&
    (message.meta?.replied === true || message.meta?.explicitMention === true)
  );
}

/** The author has an explicit mention of Junior pending or running. */
function hasActiveTurnInput(
  mailbox: readonly InboundMessage[],
  author: PassiveGateAuthor,
): boolean {
  return mailbox.some((entry) => {
    const metadata = parseSlackMetadata(entry.input.metadata);
    const explicit =
      metadata?.route === "mention" || metadata?.message.isMention === true;
    return (
      explicit &&
      isSameAuthor(author, {
        identityId: entry.input.authorIdentityId,
        userId: entry.input.authorId,
      })
    );
  });
}

/** The author has a Turn input saved in this Conversation. */
function hasStoredTurnInput(
  messages: readonly ConversationMessage[],
  author: PassiveGateAuthor,
): boolean {
  return messages.some(
    (message) =>
      isTurnInput(message) && isSameAuthor(author, messageAuthor(message)),
  );
}

/**
 * Return whether another person spoke after the later of Junior's last reply
 * and the author's last Turn input. Their message then likely answers that
 * person, not Junior. Bots, Event messages, and Turn inputs do not count.
 */
function isFloorTaken(
  messages: readonly ConversationMessage[],
  author: PassiveGateAuthor,
  turnRunning: boolean,
): boolean {
  let lastReply = -1;
  let lastInput = -1;
  let lastAnyInput = -1;
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") lastReply = index;
    if (!isTurnInput(message)) continue;
    lastAnyInput = index;
    if (isSameAuthor(author, messageAuthor(message))) lastInput = index;
  }
  // A follow-up during the author's own running Turn steers it, even after a
  // teammate's aside.
  if (turnRunning && lastInput > lastReply && lastInput === lastAnyInput) {
    return false;
  }
  return messages
    .slice(Math.max(lastReply, lastInput) + 1)
    .some(
      (message) =>
        message.role === "user" &&
        message.author?.isBot !== true &&
        !message.meta?.eventType &&
        !isTurnInput(message) &&
        !isSameAuthor(author, messageAuthor(message)),
    );
}

/**
 * Run the passive gate on a subscribed-thread message, after the stop check.
 * With passive routing off, it skips every message.
 * A message that opens with an address to Junior is marked as an explicit
 * mention, so the worker replies to it as to an `@` mention. Return why the
 * gate skips the message, or undefined to let it reach the worker.
 */
export async function gatePassiveMessage(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  args: {
    botUserName: string;
    conversationId: string;
    isAuthorTrusted: () => Promise<boolean>;
    message: Message;
    resolveUser: () => Promise<User | undefined>;
    state: StateAdapter;
    text: string;
  },
): Promise<string | undefined> {
  if (!isExperimentalFeatureEnabled(app, "passive-routing")) {
    return `${SubscribedReplyReason.PassiveDisabled}:passive-routing`;
  }
  if (args.message.author.isBot === true) return PassiveGateSkip.BotAuthor;
  if (
    opensWithBotAddress(args.text, args.botUserName) &&
    (await args.isAuthorTrusted())
  ) {
    args.message.isMention = true;
    return undefined;
  }
  const author = {
    identityId: getMessageAuthorIdentityId(args.message),
    userId: args.message.author.userId,
  };
  const [history, work] = await Promise.all([
    app.stores.events.loadMessageHistory(args.conversationId),
    getConversationWorkState({
      conversationId: args.conversationId,
      state: args.state,
    }),
  ]);
  const messages = projectConversationMessages(history);
  // A follow-up to the author's own pending mention steers that Turn.
  if (hasActiveTurnInput(work?.messages ?? [], author)) return undefined;
  const hasTurnInput = hasStoredTurnInput(messages, author);
  const turnRunning = (work?.runningInboundMessageIds.length ?? 0) > 0;
  if (hasTurnInput && !isFloorTaken(messages, author, turnRunning)) {
    return undefined;
  }
  // The assignee of an open question answers it, even after others spoke.
  if (
    await hasOpenQuestionForUser(app, {
      conversationId: args.conversationId,
      resolveUser: args.resolveUser,
    })
  ) {
    return undefined;
  }
  return hasTurnInput ? PassiveGateSkip.FloorTaken : PassiveGateSkip.NotEngaged;
}
