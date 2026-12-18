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
import { buildSlackInboundMessage } from "@/chat/ingress/slack-inbound-message";
import type { SlackMessageRoute } from "@/chat/slack/message/metadata";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import {
  appendAndEnqueueInboundMessage,
  isInboundMessageSaved,
} from "@/turn-steps/inbound-append";
import type { AppContext } from "@/app/context-types";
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
    threadStore?: ThreadStore | undefined;
    installation: SlackInstallationContext;
  },
): Promise<string> {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- inbound Thread.id
  const providerSlackThread = parseSlackThreadId(args.canonicalSlackThreadId);
  const threadStore = args.threadStore ?? app.stores.threads;
  if (!providerSlackThread) {
    return args.canonicalSlackThreadId;
  }
  const ownerId = await findSlackThreadOwnerId(app, {
    channelId: providerSlackThread.channelId,
    threadStore,
    teamId: args.installation.teamId ?? "",
    threadTs: providerSlackThread.threadTs,
  });
  if (ownerId) {
    return ownerId;
  }
  if (args.claimAtMs === undefined || !args.installation.teamId) {
    return args.canonicalSlackThreadId;
  }
  const settings = await readLocationConfigurationValues({
    db: app.sql.db(),
    destination: {
      platform: "slack",
      teamId: args.installation.teamId,
      channelId: providerSlackThread.channelId,
    },
  });
  return await threadStore.claimProviderThreadOwner({
    kind: newThreadKind(settings[THREAD_KIND_KEY], app.config.configDefaults),
    atMs: args.claimAtMs,
    threadId: args.canonicalSlackThreadId,
    provider: "slack",
    providerThreadId: providerSlackThread.threadTs,
    providerDestinationId: providerSlackThread.channelId,
    providerTenantId: args.installation.teamId,
  });
}

export async function buildSlackInput(
  app: Pick<AppContext, "config">,
  args: {
    adapter: SlackAdapter;
    threadId: string;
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
      threadId: args.threadId,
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
    threadStore?: ThreadStore | undefined;
    receivedAtMs: number;
    route: SlackMessageRoute;
    state: StateAdapter;
    threadId?: string;
  },
): Promise<void> {
  const canonicalSlackThreadId = normalizeIncomingSlackThreadId(
    args.message.threadId,
    args.message,
  );
  const threadId =
    args.threadId ??
    (await resolveThreadIdForSlackThread(app, {
      canonicalSlackThreadId,
      ...(args.route === "mention"
        ? { claimAtMs: args.receivedAtMs }
        : undefined),
      threadStore: args.threadStore,
      installation: args.installation,
    }));
  const { inbound, slackThread: thread } = await buildSlackInput(app, {
    ...args,
    threadId,
  });
  const coreSubscribed = args.route === "subscribed";
  if (coreSubscribed && !(await interruptsRunningTurn(app, inbound))) {
    await holdSubscribedSlackMessage(app, inbound);
    return;
  }
  const isSaved = () =>
    isInboundMessageSaved(app, {
      threadId,
      inboundMessageId: inbound.inboundMessageId,
      messageId: args.message.id,
    });
  const newInput =
    (args.route === "mention" || coreSubscribed) && !(await isSaved());
  const session = newInput
    ? await leadSession(app, threadId, args.message)
    : undefined;
  const react =
    newInput &&
    !(session && (args.facts?.reviewItemChange || args.message.author.isBot));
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
    threadStore: args.threadStore,
    slackBotUserId: args.adapter.botUserId,
    ...(coreSubscribed ? { slackReceipt: true } : undefined),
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
