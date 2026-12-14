import {
  ARTIFACT_PREVIEW_REOPEN_QUEUE_TOPIC,
  ARTIFACT_PUBLISH_QUEUE_TOPIC,
  BACKGROUND_COMPACTION_QUEUE_TOPIC,
  CACHE_WARMUP_QUEUE_TOPIC,
  DEFAULT_CONVERSATION_WORK_QUEUE_TOPIC,
  PLUGIN_TASK_QUEUE_TOPIC,
  WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC,
} from "@/chat/queue/topics";
import { SLACK_PASSIVE_ROUTE_TOPIC } from "@/chat/ingress/slack-passive-route-topic";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import type { Env } from "@/config/fields";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";
import { ASSISTANT_THREAD_TITLE_TOPIC } from "@/turn-steps/assistant-thread-title-topic";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import { compat__wakeTopic } from "@/turn-steps/compat__wake-topic";
import {
  JUNIOR_ARTIFACT_PREVIEW_REOPEN_CALLBACK_ROUTE,
  JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE,
  JUNIOR_ASSISTANT_THREAD_TITLE_CALLBACK_ROUTE,
  JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE,
  JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE,
  JUNIOR_CACHE_WARMUP_CALLBACK_ROUTE,
  JUNIOR_CONTEXT_COMPACTION_CALLBACK_ROUTE,
  JUNIOR_THREAD_WORK_CALLBACK_ROUTE,
  JUNIOR_DELIVERY_RETRY_CALLBACK_ROUTE,
  JUNIOR_PLUGIN_TASK_CALLBACK_ROUTE,
  JUNIOR_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_TURN_WAKE_CALLBACK_ROUTE,
  JUNIOR_WORKSPACE_SNAPSHOT_JOB_CALLBACK_ROUTE,
} from "@/deployment";

// Only build code reads this list: the Vercel queue triggers and the dev
// queue server. So it lives in build/ and may name the topics of chat and of
// core and delivery, and chat/ never imports core.

/**
 * Return the callback route of each queue consumer group. The queue pushes
 * each message of a topic to every route of that topic. `env` is the build's
 * env.
 */
export function queueCallbackRoutes(
  env: Env,
): { route: string; topic: string }[] {
  return [
    {
      route: JUNIOR_THREAD_WORK_CALLBACK_ROUTE,
      // The runtime resolves the same env var in its queue config.
      topic:
        env["JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC"]?.trim() ||
        DEFAULT_CONVERSATION_WORK_QUEUE_TOPIC,
    },
    {
      route: JUNIOR_PLUGIN_TASK_CALLBACK_ROUTE,
      topic: PLUGIN_TASK_QUEUE_TOPIC,
    },
    {
      route: JUNIOR_WORKSPACE_SNAPSHOT_JOB_CALLBACK_ROUTE,
      topic: WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC,
    },
    {
      route: JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE,
      topic: ARTIFACT_PUBLISH_QUEUE_TOPIC,
    },
    {
      route: JUNIOR_ARTIFACT_PREVIEW_REOPEN_CALLBACK_ROUTE,
      topic: ARTIFACT_PREVIEW_REOPEN_QUEUE_TOPIC,
    },
    {
      route: JUNIOR_CACHE_WARMUP_CALLBACK_ROUTE,
      topic: CACHE_WARMUP_QUEUE_TOPIC,
    },
    {
      route: JUNIOR_CONTEXT_COMPACTION_CALLBACK_ROUTE,
      topic: BACKGROUND_COMPACTION_QUEUE_TOPIC,
    },
    {
      route: JUNIOR_TURN_WAKE_CALLBACK_ROUTE,
      // The runtime names the same topic in its engine context.
      topic: compat__wakeTopic(env["JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC"]),
    },
    { route: JUNIOR_TURN_ENDED_CALLBACK_ROUTE, topic: TURN_ENDED_TOPIC },
    // The steps that read a Turn's sent replies and end event. The Turn-ended
    // consumer sends each Turn-settled message once it writes them.
    {
      route: JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE,
      topic: TURN_SETTLED_TOPIC,
    },
    {
      route: JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE,
      topic: TURN_SETTLED_TOPIC,
    },
    {
      route: JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE,
      topic: TURN_SETTLED_TOPIC,
    },
    {
      route: JUNIOR_DELIVERY_RETRY_CALLBACK_ROUTE,
      topic: DELIVERY_RETRY_TOPIC,
    },
    {
      route: JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE,
      topic: SLACK_PASSIVE_ROUTE_TOPIC,
    },
    {
      route: JUNIOR_ASSISTANT_THREAD_TITLE_CALLBACK_ROUTE,
      topic: ASSISTANT_THREAD_TITLE_TOPIC,
    },
  ];
}
