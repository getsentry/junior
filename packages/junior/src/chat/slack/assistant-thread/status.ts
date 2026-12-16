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

export function createSlackAdapterAssistantStatusSession(args: {
  channelId?: string | undefined;
  threadTs?: string | undefined;
  getSlackAdapter: () => Pick<SlackAdapter, "setAssistantStatus">;
  loadingMessages: string[];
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
    now: args.now,
    setTimer: args.setTimer,
    clearTimer: args.clearTimer,
    random: args.random,
  });
}

export function createSlackWebApiAssistantStatusSession(
  app: Pick<AppContext, "config">,
  args: {
    channelId?: string;
    threadTs?: string | undefined;
    loadingMessages: string[];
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
    now: args.now,
    setTimer: args.setTimer,
    clearTimer: args.clearTimer,
    random: args.random,
  });
}
