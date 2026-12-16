import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import {
  ThreadImpl as SlackThreadImpl,
  type Message,
  type StateAdapter,
} from "chat";
import {
  stopThread,
  type StopThreadResult,
  type StopRequest,
} from "@/threads/stop";
import type { ThreadStore } from "@/threads/store";
import { createSlackDestination } from "@/chat/destination";
import { SubscribedReplyReason } from "@/chat/services/subscribed-decision";
import type { SlackInstallationContext } from "@/chat/slack/adapter-context";
import { createSlackWebApiStatusSender } from "@/chat/slack/assistant-thread/status-send";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  clearSlackPendingReactions,
  slackInboundMessageId,
} from "@/chat/task-execution/slack-work";
import { saveSkippedSlackMessage } from "./slack-skipped-message";

export const SLACK_STOP_ACK = "Stopped.";

export function slackStopButtonRequest(args: {
  channelId: string;
  conversationId: string;
  eventTs: string;
  installation: SlackInstallationContext;
}): StopRequest {
  return {
    conversationId: args.conversationId,
    createdAtMs: Math.floor(Number(args.eventTs) * 1_000),
    destination: createSlackDestination({
      channelId: args.channelId,
      teamId: args.installation.teamId,
    }),
    inboundMessageId: slackInboundMessageId({
      conversationId: args.conversationId,
      installation: args.installation,
      slackId: `agent_session_stopped:${args.eventTs}`,
    }),
    source: "slack",
  };
}

export async function handleSlackStop(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    adapter: SlackAdapter;
    canonicalSlackThreadId: string;
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    queue: ThreadWorkQueue;
    request?: StopRequest | undefined;
    slackThread?: { channelId: string; threadTs: string } | undefined;
    state: StateAdapter;
    stopMessage?: { message: Message; stopReason: string };
  },
): Promise<void> {
  if (args.stopMessage) {
    await saveSkippedSlackMessage(app, {
      conversationId: args.conversationId,
      message: args.stopMessage.message,
      skippedReason: `${SubscribedReplyReason.ThreadOptOut}:${args.stopMessage.stopReason}`,
    });
  }
  let duplicate = false;
  let stopped: StopThreadResult;
  try {
    stopped = await stopThread(app, {
      conversationId: args.conversationId,
      conversationStore: args.conversationStore,
      message: args.request,
      queue: args.queue,
      state: args.state,
    });
    duplicate = stopped.status === "duplicate";
  } finally {
    if (!duplicate) {
      await createSlackWebApiStatusSender(app, {
        channelId: args.slackThread?.channelId,
        threadTs: args.slackThread?.threadTs,
      })("");
    }
  }
  if (stopped.status === "duplicate") {
    return;
  }
  if (stopped.status === "requested") {
    await clearSlackPendingReactions(app, {
      getSlackAdapter: () => args.adapter,
      messages: stopped.pendingMessages,
      state: args.state,
    });
  }

  if (!args.stopMessage && stopped.status !== "requested") {
    return;
  }

  const slackThread = new SlackThreadImpl({
    adapter: args.adapter,
    stateAdapter: args.state,
    id: args.canonicalSlackThreadId,
    channelId: args.adapter.channelIdFromThreadId(args.canonicalSlackThreadId),
    isDM: args.adapter.isDM(args.canonicalSlackThreadId),
  });
  await slackThread.post(SLACK_STOP_ACK);
}

export async function stopCodeChannelThread(
  app: Parameters<typeof handleSlackStop>[0],
  args: {
    adapter: SlackAdapter;
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    queue: ThreadWorkQueue;
    request?: StopRequest | undefined;
    state: StateAdapter;
  },
): Promise<void> {
  const stopped = await stopThread(app, {
    conversationId: args.conversationId,
    conversationStore: args.conversationStore,
    message: args.request,
    queue: args.queue,
    state: args.state,
  });
  if (stopped.status === "requested") {
    await clearSlackPendingReactions(app, {
      getSlackAdapter: () => args.adapter,
      messages: stopped.pendingMessages,
      state: args.state,
    });
  }
}
