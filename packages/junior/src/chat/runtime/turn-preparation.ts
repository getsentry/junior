/**
 * Turn state preparation.
 *
 * This module turns durable chat thread state plus the current Slack message
 * into the state needed before agent execution. It owns conversation backfill,
 * memory/context rendering, vision hydration, and configuration; it should not execute the agent or post replies.
 */
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import type { Message, Thread as SlackThread } from "chat";
import { coerceConversationState } from "@/chat/state/conversation";
import type {
  ConversationMessage,
  ConversationState,
} from "@/chat/state/conversation";
import { setSpanAttributes } from "@/chat/logging";
import { getSlackThreadTs } from "@/chat/runtime/slack-message";
import type { SandboxRef } from "@/chat/sandbox/ref";
import {
  estimateConversationMessagesTokens,
  normalizeConversationText,
  trimConversationMessages,
  upsertConversationMessage,
} from "@/chat/services/conversation-memory";
import { buildConversationContext } from "@/chat/slack/thread-context";
import {
  hasPendingImageHydration,
  hasPotentialImageAttachment,
  isVisionEnabled,
} from "@/chat/slack/vision-context";
import {
  loadConversationVisionCache,
  persistConversationVisionCache,
} from "@/chat/slack/vision-cache";
import {
  getLocationConfigurationService,
  getPersistedSandboxState,
  getPersistedConversationState,
} from "@/chat/runtime/conversation-state";
import {
  hydrateConversationMessages,
  persistConversationMessages,
  persistConversationMessageWindow,
} from "@/conversations/messages";
import { loadThreadContextTrimFloor } from "@/conversations/thread-context";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import { parseContent } from "@/chat/slack/message/content";
import type {
  PrepareTurnStateInput,
  TurnContext,
} from "@/chat/runtime/turn-input";
import { toConversationMessage } from "@/chat/runtime/conversation-message";

const BACKFILL_MESSAGE_LIMIT = 80;

export interface PreparedTurnState {
  configuration?: Record<string, unknown>;
  locationConfiguration?: LocationConfigurationService;
  conversation: ConversationState;
  /** Latest thread Messages for reply decisions. A Turn prompt builds its own. */
  conversationContext?: string | undefined;
  sandboxRef?: SandboxRef | undefined;
  userMessageAlreadyReplied?: boolean;
  userMessageId?: string;
}

export interface PrepareTurnStateDeps {
  hydrateConversationVisionContext: (
    conversation: ConversationState,
    context: TurnContext & { threadTs?: string | undefined },
  ) => Promise<void>;
  resolveBackfillMessageActors: (
    messages: Message[],
    destination: PrepareTurnStateInput["destination"],
  ) => Promise<void>;
  /** The bot name, the models that read images, and the context budget. */
  bot: Pick<
    BotConfig,
    "contextWindowTokens" | "fastModelId" | "userName" | "visionModelId"
  >;
}

function getBackfillText(entry: Message): string | undefined {
  const text = normalizeConversationText(parseContent(entry).text);
  return text || undefined;
}

/**
 * The text Messages of a thread's newest Slack messages, oldest first, as a
 * Turn seeds a thread it has no Messages for. A failed fetch seeds none.
 */
export async function fetchSlackThreadBackfill(
  messages: AsyncIterable<Message>,
  resolveMessageActors: (messages: Message[]) => Promise<void>,
): Promise<ConversationMessage[]> {
  const fetched: Message[] = [];
  try {
    for await (const entry of messages) {
      fetched.push(entry);
      if (fetched.length >= BACKFILL_MESSAGE_LIMIT) {
        break;
      }
    }
  } catch {
    return [];
  }
  const oldestFirst = fetched.reverse();
  await resolveMessageActors(oldestFirst);
  return oldestFirst.flatMap((entry) => {
    const text = getBackfillText(entry);
    return text ? [toConversationMessage({ entry, text })] : [];
  });
}

/**
 * Seed durable conversation memory before the current turn so routing and
 * trimming can reason over a thread even when no prior app state exists.
 */
async function seedConversationBackfill(
  slackThread: SlackThread,
  conversation: ConversationState,
  currentTurn: {
    messageId: string;
    messageCreatedAtMs: number;
  },
  resolveMessageActors: (messages: Message[]) => Promise<void>,
): Promise<"recent_messages" | "thread_fetch"> {
  if (
    conversation.messages.length > 0 ||
    conversation.historyFromSeq !== undefined
  ) {
    return "recent_messages";
  }

  const seeded = await fetchSlackThreadBackfill(
    slackThread.messages,
    resolveMessageActors,
  );
  let source: "recent_messages" | "thread_fetch" =
    seeded.length > 0 ? "thread_fetch" : "recent_messages";

  if (seeded.length === 0) {
    try {
      await slackThread.refresh();
    } catch {}

    const fromRecent = slackThread.recentMessages.slice(
      -BACKFILL_MESSAGE_LIMIT,
    );
    await resolveMessageActors(fromRecent);
    for (const entry of fromRecent) {
      const text = getBackfillText(entry);
      if (text) {
        seeded.push(toConversationMessage({ entry, text }));
      }
    }
    source = "recent_messages";
  }

  for (const message of seeded) {
    if (
      message.id !== currentTurn.messageId &&
      message.createdAtMs > currentTurn.messageCreatedAtMs
    ) {
      continue;
    }
    if (
      message.id !== currentTurn.messageId &&
      message.createdAtMs === currentTurn.messageCreatedAtMs &&
      message.id > currentTurn.messageId
    ) {
      continue;
    }
    upsertConversationMessage(conversation, message);
  }

  return source;
}

/** Build the turn-state preparer from injected conversation services. */
export function createPrepareTurnState(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  deps: PrepareTurnStateDeps,
) {
  return async function prepareTurnState(
    args: PrepareTurnStateInput,
  ): Promise<PreparedTurnState> {
    const { conversationId } = args.context;
    const existingState = await getPersistedConversationState(
      app,
      conversationId,
    );
    const sandboxRef = getPersistedSandboxState(existingState);
    const conversation = coerceConversationState(existingState);
    if (isVisionEnabled(deps.bot)) {
      conversation.vision = await loadConversationVisionCache(
        app,
        conversationId,
      );
    }
    await hydrateConversationMessages(app, { conversation, conversationId });
    const locationConfiguration =
      args.locationConfiguration ??
      getLocationConfigurationService(app, args.destination);
    const configuration = await locationConfiguration.resolveValues();

    const backfillSource = args.skipBackfill
      ? undefined
      : await seedConversationBackfill(
          args.slackThread,
          conversation,
          {
            messageId: args.message.id,
            messageCreatedAtMs: args.message.metadata.dateSent.getTime(),
          },
          (messages) =>
            deps.resolveBackfillMessageActors(messages, args.destination),
        );
    for (const queued of args.queuedMessages ?? []) {
      const queuedMessage = toConversationMessage({
        entry: queued.message,
        explicitMention: queued.explicitMention,
        text: queued.userText,
      });
      upsertConversationMessage(conversation, queuedMessage);
    }

    const incomingUserMessage = toConversationMessage({
      entry: args.message,
      explicitMention: args.explicitMention,
      text: args.text.userText,
    });
    const userMessageAlreadyReplied = conversation.messages.some(
      (entry) => entry.id === incomingUserMessage.id && entry.meta?.replied,
    );

    const userMessageId = upsertConversationMessage(
      conversation,
      incomingUserMessage,
    );

    const messageHasPotentialImageAttachment =
      hasPotentialImageAttachment(args.message.attachments) ||
      (args.queuedMessages ?? []).some((queued) =>
        hasPotentialImageAttachment(queued.message.attachments),
      );

    const shouldHydrateVisionContext =
      !conversation.vision.backfillCompletedAtMs ||
      messageHasPotentialImageAttachment ||
      hasPendingImageHydration(conversation);

    if (isVisionEnabled(deps.bot) && shouldHydrateVisionContext) {
      await deps.hydrateConversationVisionContext(conversation, {
        conversationId,
        slackThreadId: args.context.slackThreadId,
        channelId: args.context.channelId,
        actorId: args.context.actorId,
        runId: args.context.runId,
        threadTs: getSlackThreadTs(args.message),
      });
      await persistConversationVisionCache(
        app,
        conversationId,
        conversation.vision,
      );
    }

    // Record the visible transcript after vision hydration (so the current
    // turn's messages capture their image-context meta) but before trimming
    // drops older Messages, so every live message reaches SQL at least once.
    await persistConversationMessages(app, { conversation, conversationId });
    // Reload so every Message has its seq. The Turn saves the highest seq
    // as its thread context cursor.
    await hydrateConversationMessages(app, { conversation, conversationId });

    if (
      (await trimConversationMessages(conversation, deps.bot, () =>
        loadThreadContextTrimFloor(app, conversationId),
      )) &&
      conversation.historyFromSeq !== undefined
    ) {
      await persistConversationMessageWindow(app, {
        conversationId,
        historyFromSeq: conversation.historyFromSeq,
      });
    }

    const conversationContext = buildConversationContext(conversation, {
      assistantName: deps.bot.userName,
      excludeMessageIds: [userMessageId],
    }).text;

    setSpanAttributes({
      "app.backfill_source": backfillSource ?? "none",
      "app.context_tokens_estimated": estimateConversationMessagesTokens(
        conversation,
        deps.bot.userName,
      ),
    });

    return {
      configuration,
      locationConfiguration,
      conversation,
      sandboxRef,
      conversationContext,
      userMessageAlreadyReplied,
      userMessageId,
    };
  };
}
