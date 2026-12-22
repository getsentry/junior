import type { AppContext } from "@/app/context";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import {
  ARTIFACT_PUBLISH_QUEUE_TOPIC,
  CACHE_WARMUP_QUEUE_TOPIC,
  PLUGIN_TASK_QUEUE_TOPIC,
} from "@/chat/queue/topics";
import { SLACK_PASSIVE_ROUTE_TOPIC } from "@/chat/ingress/slack-passive-route-topic";
import { queueCallbackRoutes } from "@/build/queue-routes";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";
import { ASSISTANT_THREAD_TITLE_TOPIC } from "@/turn-steps/assistant-thread-title-topic";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import {
  JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE,
  JUNIOR_ASSISTANT_THREAD_TITLE_CALLBACK_ROUTE,
  JUNIOR_CACHE_WARMUP_CALLBACK_ROUTE,
  JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE,
  JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE,
  JUNIOR_DELIVERY_RETRY_CALLBACK_ROUTE,
  JUNIOR_PLUGIN_TASK_CALLBACK_ROUTE,
  JUNIOR_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_TURN_WAKE_CALLBACK_ROUTE,
} from "@/deployment";

const APP_URL = "http://fixture.localhost";

export async function startCoreTurnQueue(
  appContext: AppContext,
  args: {
    fetch: (request: Request) => Promise<Response>;
    track: (task: Promise<unknown>, request: Request) => void;
    cacheWarmups?: boolean;
  },
): Promise<LocalVercelQueueServer> {
  const config = appContext.config;
  const port = config.queue.apiUrl
    ? Number(new URL(config.queue.apiUrl).port)
    : 0;
  if (!port) {
    throw new Error(
      "The core Turn engine runs a local queue server. Set createApp({ queue: { apiUrl } }) to a free local URL with a port, such as http://127.0.0.1:4100.",
    );
  }
  const wakeTopic = queueCallbackRoutes(process.env).find(
    ({ route }) => route === JUNIOR_TURN_WAKE_CALLBACK_ROUTE,
  )?.topic;
  return await startLocalVercelQueueServer({
    consumers: [
      {
        consumerGroup: "local",
        topic: wakeTopic ?? "",
        url: new URL(JUNIOR_TURN_WAKE_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "local",
        topic: TURN_ENDED_TOPIC,
        url: new URL(JUNIOR_TURN_ENDED_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "automations",
        topic: TURN_SETTLED_TOPIC,
        url: new URL(JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "slack",
        topic: TURN_SETTLED_TOPIC,
        url: new URL(JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "end-tasks",
        topic: TURN_SETTLED_TOPIC,
        url: new URL(JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "local",
        topic: DELIVERY_RETRY_TOPIC,
        url: new URL(JUNIOR_DELIVERY_RETRY_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "local",
        topic: SLACK_PASSIVE_ROUTE_TOPIC,
        url: new URL(JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "local",
        topic: ASSISTANT_THREAD_TITLE_TOPIC,
        url: new URL(JUNIOR_ASSISTANT_THREAD_TITLE_CALLBACK_ROUTE, APP_URL)
          .href,
      },
      {
        consumerGroup: "local",
        topic: ARTIFACT_PUBLISH_QUEUE_TOPIC,
        url: new URL(JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE, APP_URL).href,
      },
      {
        consumerGroup: "local",
        topic: PLUGIN_TASK_QUEUE_TOPIC,
        url: new URL(JUNIOR_PLUGIN_TASK_CALLBACK_ROUTE, APP_URL).href,
      },
      ...(args.cacheWarmups
        ? [
            {
              consumerGroup: "local",
              topic: CACHE_WARMUP_QUEUE_TOPIC,
              url: new URL(JUNIOR_CACHE_WARMUP_CALLBACK_ROUTE, APP_URL).href,
            },
          ]
        : []),
    ],
    fetch: (request) => {
      const response = args.fetch(request);
      args.track(response, request);
      return response;
    },
    port,
  });
}
