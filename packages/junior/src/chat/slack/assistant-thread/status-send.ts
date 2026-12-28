import type { SlackAdapter } from "@chat-adapter/slack";
import { logWarn, withSpan } from "@/chat/logging";
import { getSlackClient } from "@/chat/slack/client";
import { normalizeSlackChannelId } from "@/chat/slack-format/ids";
import type { AppContext } from "@/app/context-types";

export const SLACK_ASSISTANT_ACTIVE_STATUS = "is working on your request...";

type AssistantStatusSender = (
  text: string,
  loadingMessages?: string[],
) => Promise<void>;

export function createSlackAdapterStatusSender(args: {
  channelId?: string | undefined;
  threadTs?: string | undefined;
  getSlackAdapter: () => Pick<SlackAdapter, "setAssistantStatus">;
}): AssistantStatusSender {
  const adapter = args.getSlackAdapter() as Pick<
    SlackAdapter,
    "setAssistantStatus" | "withBotToken"
  > & {
    requestContext?: {
      getStore: () => { token?: string } | undefined;
    };
  };
  const boundToken = getSlackAdapterRequestToken(adapter);

  return async (text, loadingMessages) => {
    const channelId = args.channelId;
    const threadTs = args.threadTs;
    if (!channelId || !threadTs) {
      return;
    }

    const normalizedChannelId = normalizeSlackChannelId(channelId);
    if (!normalizedChannelId) {
      return;
    }

    const nextLoadingMessages = text ? (loadingMessages ?? [text]) : undefined;

    try {
      await withSetStatusSpan(() =>
        runWithBoundSlackToken(adapter, boundToken, () =>
          adapter.setAssistantStatus(
            normalizedChannelId,
            threadTs,
            text ? SLACK_ASSISTANT_ACTIVE_STATUS : "",
            nextLoadingMessages,
          ),
        ),
      );
    } catch (error) {
      logAssistantStatusFailure({
        status: text,
        error,
        channelId,
        normalizedChannelId,
        threadTs,
      });
    }
  };
}

export function createSlackWebApiStatusSender(
  app: Pick<AppContext, "config">,
  args: {
    channelId?: string | undefined;
    threadTs?: string | undefined;
  },
): AssistantStatusSender {
  return async (text, loadingMessages) => {
    const channelId = args.channelId;
    const threadTs = args.threadTs;
    if (!channelId || !threadTs) {
      return;
    }

    const normalizedChannelId = normalizeSlackChannelId(channelId);
    if (!normalizedChannelId) {
      return;
    }

    const nextLoadingMessages = text ? (loadingMessages ?? [text]) : undefined;

    try {
      await withSetStatusSpan(() =>
        getSlackClient(app).assistant.threads.setStatus({
          channel_id: normalizedChannelId,
          thread_ts: threadTs,
          status: text ? SLACK_ASSISTANT_ACTIVE_STATUS : "",
          ...(nextLoadingMessages
            ? { loading_messages: nextLoadingMessages }
            : undefined),
        }),
      );
    } catch (error) {
      logAssistantStatusFailure({
        status: text,
        error,
        channelId,
        normalizedChannelId,
        threadTs,
      });
    }
  };
}

async function withSetStatusSpan<T>(task: () => Promise<T>): Promise<T> {
  const method = "assistant.threads.setStatus";
  return await withSpan(
    `POST slack.com/api/${method}`,
    "http.client",
    {},
    task,
    {
      "http.request.method": "POST",
      "server.address": "slack.com",
      "url.scheme": "https",
      "url.path": `/api/${method}`,
      "app.slack.method": method,
    },
  );
}

function getSlackAdapterRequestToken(adapter: {
  requestContext?: {
    getStore: () => { token?: string } | undefined;
  };
}): string | undefined {
  const token = adapter.requestContext?.getStore()?.token;
  if (typeof token !== "string") {
    return undefined;
  }
  const trimmed = token.trim();
  return trimmed || undefined;
}

async function runWithBoundSlackToken<T>(
  adapter: Pick<SlackAdapter, "withBotToken">,
  token: string | undefined,
  task: () => Promise<T>,
): Promise<T> {
  if (!token) {
    return await task();
  }
  return await adapter.withBotToken(token, task);
}

function logAssistantStatusFailure(args: {
  status: string;
  error: unknown;
  channelId: string;
  normalizedChannelId: string;
  threadTs: string;
}): void {
  logWarn("assistant.status.update.failed", {
    "app.slack.status_text": args.status || "(clear)",
    "app.slack.channel_id_raw": args.channelId,
    "app.slack.channel_id": args.normalizedChannelId,
    "app.slack.thread_ts": args.threadTs,
    "exception.message":
      args.error instanceof Error ? args.error.message : String(args.error),
  });
}
