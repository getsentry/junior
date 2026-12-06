import type { SlackAdapter } from "@chat-adapter/slack";
import {
  createAssistantStatusScheduler,
  type AssistantStatusSession,
  type TimerHandle,
} from "@/chat/slack/assistant-thread/status-scheduler";
import {
  createSlackAdapterStatusSender,
  createSlackWebApiStatusSender,
} from "@/chat/slack/assistant-thread/status-send";
import type { AppContext } from "@/app/context-types";
export {
  makeAssistantStatus,
  type AssistantStatusSpec,
} from "@/chat/slack/assistant-thread/status-render";
export type { AssistantStatusSession } from "@/chat/slack/assistant-thread/status-scheduler";

/**
 * Create a Slack adapter-backed session for Slack's assistant loading state.
 *
 * The session accepts internal progress updates and leaves it to the sender to
 * map them onto Slack's fixed generic `status` field plus dynamic
 * `loading_messages`.
 */
export function createSlackAdapterAssistantStatusSession(args: {
  channelId?: string | undefined;
  threadTs?: string | undefined;
  getSlackAdapter: () => Pick<SlackAdapter, "setAssistantStatus">;
  /** Slack's rotating loading texts, from the bot config. */
  loadingMessages: string[];
  /** Least time a status shows, from the bot config. */
  minVisibleMs: number;
  now?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => TimerHandle;
  clearTimer?: (timer: TimerHandle) => void;
  random?: () => number;
}): AssistantStatusSession {
  return createAssistantStatusScheduler({
    sendStatus: createSlackAdapterStatusSender({
      channelId: args.channelId,
      threadTs: args.threadTs,
      getSlackAdapter: args.getSlackAdapter,
    }),
    loadingMessages: args.loadingMessages,
    minVisibleMs: args.minVisibleMs,
    now: args.now,
    setTimer: args.setTimer,
    clearTimer: args.clearTimer,
    random: args.random,
  });
}

/**
 * Create a Web API-backed session for Slack's assistant loading state in
 * resume/callback flows that do not use the adapter thread object.
 */
export function createSlackWebApiAssistantStatusSession(
  app: Pick<AppContext, "config">,
  args: {
    channelId?: string;
    threadTs?: string | undefined;
    /** Slack's rotating loading texts, from the bot config. */
    loadingMessages: string[];
    /** Least time a status shows, from the bot config. */
    minVisibleMs: number;
    now?: () => number;
    setTimer?: (callback: () => void, delayMs: number) => TimerHandle;
    clearTimer?: (timer: TimerHandle) => void;
    random?: () => number;
  },
): AssistantStatusSession {
  return createAssistantStatusScheduler({
    sendStatus: createSlackWebApiStatusSender(app, {
      channelId: args.channelId,
      threadTs: args.threadTs,
    }),
    loadingMessages: args.loadingMessages,
    minVisibleMs: args.minVisibleMs,
    now: args.now,
    setTimer: args.setTimer,
    clearTimer: args.clearTimer,
    random: args.random,
  });
}
