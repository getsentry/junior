import { type AppContext } from "@/app/context";
import { EVENT_SEARCH_REGISTRATION_NAME } from "@/threads/event-embedding";
import {
  createVercelPluginTaskSender,
  type PluginTaskQueueMessage,
} from "@/chat/plugins/task-queue";
import { processPluginTask } from "@/turn-steps/plugin-task-runner";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import { createSlackWebhookTestClient } from "./slack/webhook-client";
import type { Destination } from "@sentry/junior-plugin-api";
import { runHeartbeat } from "@/chat/agent-dispatch/heartbeat";
import { createIdentityDispatcher } from "@/chat/agent-dispatch/identity";
import { createEventAppPublisher } from "@/chat/events/delivery/app-publisher";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import { handleSlackWebhook } from "@/chat/ingress/slack-webhook";
import { slackEventsApiEnvelope } from "./slack/factories/events";
import { createWaitUntilCollector } from "./wait-until";

export const THREAD_ID = "slack:C123:1712345.0001";
export const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const satisfies Destination;
export const SLACK_BOT_USER_ID = "U0BOT";
export const SLACK_SIGNING_SECRET = "slack-signature-fixture";

export function slackWebhookRequest(body: unknown): Request {
  return createSlackWebhookTestClient({
    signingSecret: SLACK_SIGNING_SECRET,
  }).event(body);
}

export function slackEnvelope(input: {
  channel?: string;
  eventType?: "app_mention" | "message";
  text?: string;
  threadTs?: string | undefined;
  ts?: string;
  user?: string;
}) {
  return slackEventsApiEnvelope({
    ...input,
    channel: input.channel ?? "C123",
    ts: input.ts ?? "1712345.0001",
    user: input.user ?? "U123",
    text: input.text ?? `<@${SLACK_BOT_USER_ID}> hello`,
  });
}

export async function handleSlackWebhookAndFlush(
  args: Omit<Parameters<typeof handleSlackWebhook>[0], "waitUntil">,
): Promise<Response> {
  const waitUntil = createWaitUntilCollector();
  const response = await handleSlackWebhook({
    ...args,
    waitUntil: waitUntil.fn,
  });
  await waitUntil.flush();
  return response;
}

export function deferred<T = void>(): {
  promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

export function createSlackAdapterFixture() {
  return createJuniorSlackAdapter({
    botToken: "slack-bot-fixture",
    botUserId: SLACK_BOT_USER_ID,
    signingSecret: SLACK_SIGNING_SECRET,
  });
}

export const THREAD_TS = "1712345.0001";

export async function runTestHeartbeat(
  app: AppContext,
  nowMs: number,
  sendPluginTask: SendPluginTask = createVercelPluginTaskSender(app),
): Promise<void> {
  await runHeartbeat({
    app: app,
    sendPluginTask,
    dispatchForIdentity: createIdentityDispatcher(app),
    events: createEventAppPublisher(app),
    nowMs,
  });
}

export async function queueEventSearchRuns(
  app: AppContext,
): Promise<PluginTaskQueueMessage[]> {
  const runs: PluginTaskQueueMessage[] = [];
  await runTestHeartbeat(app, Date.now(), async (message) => {
    if (message.plugin === EVENT_SEARCH_REGISTRATION_NAME) runs.push(message);
  });
  return runs;
}

export async function deliverPluginTask(
  app: AppContext,
  message: PluginTaskQueueMessage,
): Promise<void> {
  await processPluginTask(message, {
    app,
    events: createEventAppPublisher(app),
    sendPluginTask: createVercelPluginTaskSender(app),
  });
}

export async function runEventSearchHeartbeat(app: AppContext): Promise<void> {
  for (const message of await queueEventSearchRuns(app)) {
    await deliverPluginTask(app, message);
  }
}
