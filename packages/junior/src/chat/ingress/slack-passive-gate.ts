import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import type { Message, StateAdapter } from "chat";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { projectThreadMessages } from "@/threads/message-projection";
import { hasOpenQuestionForUser } from "@/inbox/actions";
import { getMessageAuthorIdentityId } from "@/chat/services/message-actor-identity";
import { SubscribedReplyReason } from "@/chat/services/subscribed-decision";
import type { SlackInstallationContext } from "@/chat/slack/adapter-context";
import type { ThreadMessage } from "@/chat/state/thread";
import { slackInboundMessageId } from "@/chat/task-execution/slack-work";
import type { InboundMessage } from "@/chat/task-execution/state";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { hasOpenInputFrom } from "@/core/turn/inbox";

const PassiveGateSkip = {
  BotAuthor: "bot_author",
  NotEngaged: "not_engaged",
  FloorTaken: "floor_taken",
} as const;

interface PassiveGateAuthor {
  identityId?: string | undefined;
  userId: string;
}

const REQUEST_WORDS =
  "(?:can|could|would|will)\\s+you|please|pls|what|why|how|when|where|who|which";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function opensWithBotAddress(
  text: string,
  botNames: readonly string[],
): boolean {
  if (/^\s*!!/.test(text)) return true;
  const names = [...new Set(botNames.filter(Boolean))]
    .map(escapeRegExp)
    .join("|");
  return new RegExp(
    `^\\s*(?:(?:hey|hi|yo|ok|okay)[\\s,]+)?@?(?:${names})(?:\\s*[,:!]|\\s+(?:${REQUEST_WORDS})\\b)`,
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

function messageAuthor(message: ThreadMessage) {
  return {
    identityId: message.authorIdentityId,
    userId: message.author?.userId,
  };
}

function isTurnInput(message: ThreadMessage): boolean {
  return (
    message.role === "user" &&
    (message.meta?.replied === true || message.meta?.explicitMention === true)
  );
}

function hasPendingTurnInput(
  mailbox: readonly InboundMessage[],
  author: PassiveGateAuthor,
): boolean {
  return mailbox.some((entry) =>
    isSameAuthor(author, {
      identityId: entry.input.authorIdentityId,
      userId: entry.input.authorId,
    }),
  );
}

function hasStoredTurnInput(
  messages: readonly ThreadMessage[],
  author: PassiveGateAuthor,
  isInput: (message: ThreadMessage) => boolean,
): boolean {
  return messages.some(
    (message) =>
      isInput(message) && isSameAuthor(author, messageAuthor(message)),
  );
}

function isFloorTaken(
  messages: readonly ThreadMessage[],
  author: PassiveGateAuthor,
  isInput: (message: ThreadMessage) => boolean,
): boolean {
  let lastReply = -1;
  let lastInput = -1;
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") lastReply = index;
    if (isInput(message) && isSameAuthor(author, messageAuthor(message))) {
      lastInput = index;
    }
  }
  return messages
    .slice(Math.max(lastReply, lastInput) + 1)
    .some(
      (message) =>
        message.role === "user" &&
        message.author?.isBot !== true &&
        !message.meta?.eventType &&
        !isInput(message) &&
        !isSameAuthor(author, messageAuthor(message)),
    );
}

export async function gatePassiveMessage(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  args: {
    conversationId: string;
    installation: SlackInstallationContext;
    isAuthorTrusted: boolean;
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
    args.isAuthorTrusted &&
    opensWithBotAddress(args.text, [
      app.config.bot.name,
      app.config.bot.slackUserName,
    ])
  ) {
    args.message.isMention = true;
    return undefined;
  }
  const author = {
    identityId: getMessageAuthorIdentityId(args.message),
    userId: args.message.author.userId,
  };
  const [history, work, hasCoreInput] = await Promise.all([
    app.stores.events.loadMessageHistory(args.conversationId),
    getThreadWorkState({
      conversationId: args.conversationId,
      state: args.state,
    }),
    author.identityId
      ? hasOpenInputFrom(
          { executor: app.sql },
          { actorIdentityId: author.identityId, threadId: args.conversationId },
        )
      : false,
  ]);
  const messages = projectThreadMessages(history);
  if (hasCoreInput || hasPendingTurnInput(work?.messages ?? [], author)) {
    return undefined;
  }
  const running = new Set(work?.runningInboundMessageIds);
  const isRunning = (message: ThreadMessage) =>
    running.has(
      slackInboundMessageId({
        conversationId: args.conversationId,
        installation: args.installation,
        slackId: message.id,
      }),
    );
  if (
    messages.some(
      (message) =>
        isRunning(message) && isSameAuthor(author, messageAuthor(message)),
    )
  ) {
    return undefined;
  }
  const isInput = (message: ThreadMessage) =>
    isTurnInput(message) || isRunning(message);
  const hasTurnInput = hasStoredTurnInput(messages, author, isInput);
  if (hasTurnInput && !isFloorTaken(messages, author, isInput)) {
    return undefined;
  }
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
