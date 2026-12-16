// Persisting one Slack message: its Conversation, its mailbox input, and
// its processing reaction, or the hold of core's reply decision.
import {
  leadSession,
  setLeadStatus,
} from "@/chat/providers/slack/lead-signals";
import { readLocationConfigurationValues } from "@/chat/configuration/sql";
import {
  newThreadKind,
  THREAD_KIND_KEY,
} from "@/chat/configuration/validation";
import type { SlackAdapter } from "@chat-adapter/slack";
import {
  ThreadImpl as SlackThreadImpl,
  type Message,
  type StateAdapter,
} from "chat";
import {
  holdSubscribedSlackMessage,
  interruptsRunningTurn,
} from "./slack-passive-route";
import type { SlackInteractionInputFacts } from "./slack-interaction-input";
import { SlackEventPersistenceError } from "./slack-event-persistence-error";
import type { ThreadStore } from "@/threads/store";
import {
  normalizeIncomingSlackThreadId,
  withNormalizedSlackThreadId,
} from "@/chat/ingress/message-router";
import { startProcessingReaction } from "@/chat/providers/slack/processing-reaction";
import type { SlackInstallationContext } from "@/chat/slack/adapter-context";
import { parseSlackThreadId } from "@/chat/slack/context";
import { findSlackThreadOwnerId } from "@/chat/slack/thread-owner";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { SlackMessageRoute } from "@/chat/task-execution/slack-metadata";
import type { InboundMessage } from "@/chat/task-execution/state";
import {
  appendAndEnqueueInboundMessage,
  isInboundMessageSaved,
} from "@/chat/task-execution/store";
import type { AppContext } from "@/app/context-types";
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";
import { writeThreadTitle } from "@/turn-steps/turn-end-tasks";

export function normalizeMessageSlackThreadId(message: Message): {
  message: Message;
  slackThreadId: string;
} {
  const slackThreadId = normalizeIncomingSlackThreadId(
    message.threadId,
    message,
  );
  return {
    message: withNormalizedSlackThreadId(message, slackThreadId),
    slackThreadId,
  };
}

async function buildSlackThread(args: {
  adapter: SlackAdapter;
  message: Message;
  route: SlackMessageRoute;
  state: StateAdapter;
}): Promise<SlackThreadImpl> {
  const normalized = normalizeMessageSlackThreadId(args.message);
  return new SlackThreadImpl({
    adapter: args.adapter,
    stateAdapter: args.state,
    id: normalized.slackThreadId,
    channelId: args.adapter.channelIdFromThreadId(normalized.slackThreadId),
    channelVisibility: args.adapter.getChannelVisibility(
      normalized.slackThreadId,
    ),
    currentMessage: normalized.message,
    initialMessage: normalized.message,
    isDM: args.adapter.isDM(normalized.slackThreadId),
    isSubscribedContext: args.route === "subscribed",
  });
}

export async function resolveThreadIdForSlackThread(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    canonicalSlackThreadId: string;
    claimAtMs?: number;
    conversationStore?: ThreadStore | undefined;
    installation: SlackInstallationContext;
  },
): Promise<string> {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- inbound Thread.id
  const providerSlackThread = parseSlackThreadId(args.canonicalSlackThreadId);
  const threadStore = args.conversationStore ?? app.stores.conversations;
  if (!providerSlackThread) {
    return args.canonicalSlackThreadId;
  }
  const ownerId = await findSlackThreadOwnerId(app, {
    channelId: providerSlackThread.channelId,
    conversationStore: threadStore,
    teamId: args.installation.teamId ?? "",
    threadTs: providerSlackThread.threadTs,
  });
  if (ownerId) {
    return ownerId;
  }
  if (args.claimAtMs === undefined || !args.installation.teamId) {
    return args.canonicalSlackThreadId;
  }
  // Claim the thread now, not at the first reply. Otherwise another
  // Thread that posts here first takes the thread, and later replies
  // split between the two.
  const settings = await readLocationConfigurationValues({
    db: app.sql.db(),
    destination: {
      platform: "slack",
      teamId: args.installation.teamId,
      channelId: providerSlackThread.channelId,
    },
  });
  return await threadStore.claimProviderConversation({
    kind: newThreadKind(settings[THREAD_KIND_KEY], app.config.configDefaults),
    atMs: args.claimAtMs,
    conversationId: args.canonicalSlackThreadId,
    provider: "slack",
    providerConversationId: providerSlackThread.threadTs,
    providerDestinationId: providerSlackThread.channelId,
    providerTenantId: args.installation.teamId,
  });
}

export async function buildSlackInput(
  app: Pick<AppContext, "config">,
  args: {
    adapter: SlackAdapter;
    conversationId: string;
    facts?: SlackInteractionInputFacts | undefined;
    installation: SlackInstallationContext;
    message: Message;
    receivedAtMs: number;
    route: SlackMessageRoute;
    state: StateAdapter;
  },
): Promise<{ inbound: InboundMessage; slackThread: SlackThreadImpl }> {
  const slackThread = await buildSlackThread(args);
  return {
    inbound: buildSlackInboundMessage(app, {
      conversationId: args.conversationId,
      installation: args.installation,
      reviewItemChange: args.facts?.reviewItemChange,
      message: args.message,
      receivedAtMs: args.receivedAtMs,
      route: args.route,
      slackThread,
    }),
    slackThread,
  };
}

export type PersistApp = Parameters<typeof appendAndEnqueueInboundMessage>[0] &
  Parameters<typeof writeThreadTitle>[0];

export async function persistSlackMessage(
  app: PersistApp,
  args: {
    adapter: SlackAdapter;
    facts?: SlackInteractionInputFacts | undefined;
    installation: SlackInstallationContext;
    message: Message;
    conversationStore?: ThreadStore | undefined;
    queue: ThreadWorkQueue;
    receivedAtMs: number;
    route: SlackMessageRoute;
    state: StateAdapter;
    conversationId?: string;
  },
): Promise<void> {
  const canonicalSlackThreadId = normalizeIncomingSlackThreadId(
    args.message.threadId,
    args.message,
  );
  const threadId =
    args.conversationId ??
    (await resolveThreadIdForSlackThread(app, {
      canonicalSlackThreadId,
      ...(args.route === "mention"
        ? { claimAtMs: args.receivedAtMs }
        : undefined),
      conversationStore: args.conversationStore,
      installation: args.installation,
    }));
  const { inbound, slackThread: thread } = await buildSlackInput(app, {
    ...args,
    conversationId: threadId,
  });
  const turnEngine = await compat__engineFor(app, threadId, {
    destination: inbound.destination,
  });
  const coreSubscribed = args.route === "subscribed" && turnEngine === "core";
  if (coreSubscribed && !(await interruptsRunningTurn(app, inbound))) {
    await holdSubscribedSlackMessage(app, inbound);
    return;
  }
  const isSaved = () =>
    isInboundMessageSaved(app, {
      conversationId: threadId,
      inboundMessageId: inbound.inboundMessageId,
      messageId: args.message.id,
      state: args.state,
    });
  const newInput =
    (args.route === "mention" || coreSubscribed) && !(await isSaved());
  const session = newInput
    ? await leadSession(app, threadId, args.message)
    : undefined;
  // A click resumes work. Its timestamp belongs to the card, not a Request.
  const react =
    newInput &&
    !(session && (args.facts?.reviewItemChange || args.message.author.isBot));
  // Finish both signals before publishing so a fast worker cannot leave
  // behind a processing reaction or status after it completes the work.
  const [receipt] = await Promise.all([
    react
      ? startProcessingReaction(app, {
          message: args.message,
          slackThread: thread,
          timeoutMs: 1_000,
        })
      : undefined,
    session && !args.message.author.isBot
      ? setLeadStatus(app, session, "processing")
      : undefined,
  ]);
  const appended = await appendAndEnqueueInboundMessage(app, {
    message: inbound,
    conversationStore: args.conversationStore,
    queue: args.queue,
    slackBotUserId: args.adapter.botUserId,
    ...(coreSubscribed ? { slackReceipt: true } : undefined),
    state: args.state,
    turnEngine,
  }).catch(async (error: unknown) => {
    const kept = await isSaved();
    if (!kept) {
      await receipt?.stop();
      if (session) await setLeadStatus(app, session, "active");
    }
    throw new SlackEventPersistenceError(error, kept);
  });
  if (appended.answered) {
    await writeThreadTitle(app, threadId);
  }
}
