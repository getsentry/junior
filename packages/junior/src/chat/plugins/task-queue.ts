import type { AppContext } from "@/app/context-types";
import type { BaseContext } from "@/base-context";
import { createHash } from "node:crypto";
import * as z from "zod";
import type { ShowInboxItem } from "@/inbox/changes";
import type { AppEventPublisher } from "@/chat/plugins/hooks/routes";
import type { SendPluginTask } from "./task-runner";
import { logWarn } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import { type QueueMessageMetadata } from "@/queue/contract";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import { PLUGIN_TASK_QUEUE_TOPIC } from "@/chat/queue/topics";

export interface PluginTaskSendOptions {
  delaySeconds?: number | undefined;
  idempotencyKey?: string;
}

export const PLUGIN_TASK_MAX_DELIVERIES = 5;
const PLUGIN_TASK_SIGN_CONTEXT = "junior.plugin_task_queue.v1";
const PLUGIN_TASK_SIGN_VERSION = "v1" as const;

export const pluginTaskParamsSchema = z
  .object({
    threadId: z.string().min(1),
    sessionId: z.string().min(1),
  })
  .strict();

export type PluginTaskParams = z.output<typeof pluginTaskParamsSchema>;

const sessionPluginTaskMessageSchema = z
  .object({
    name: z.string().min(1),
    params: pluginTaskParamsSchema,
    plugin: z.string().min(1),
  })
  .strict();

export type SessionPluginTaskMessage = z.output<
  typeof sessionPluginTaskMessageSchema
>;

const startedPluginTaskMessageSchema = z
  .object({
    name: z.string().min(1),
    payload: z.json(),
    plugin: z.string().min(1),
  })
  .strict();

export type StartedPluginTaskMessage = z.output<
  typeof startedPluginTaskMessageSchema
>;

export const pluginTaskQueueMessageSchema = z.union([
  sessionPluginTaskMessageSchema,
  startedPluginTaskMessageSchema,
]);

export type PluginTaskQueueMessage = z.output<
  typeof pluginTaskQueueMessageSchema
>;

const pluginTaskSign = {
  context: PLUGIN_TASK_SIGN_CONTEXT,
  schema: pluginTaskQueueMessageSchema,
  signatureVersion: PLUGIN_TASK_SIGN_VERSION,
  parts: (message: PluginTaskQueueMessage) =>
    "payload" in message
      ? [message.plugin, message.name, JSON.stringify(message.payload)]
      : [
          message.plugin,
          message.name,
          message.params.threadId,
          message.params.sessionId,
        ],
};

export function pluginTaskRetryDelaySeconds(deliveryCount: number): number {
  return 30 * 2 ** (Math.min(Math.max(deliveryCount, 1), 4) - 1);
}

export function pluginTaskId(args: {
  name: string;
  params: PluginTaskParams;
  plugin: string;
}): string {
  const digest = createHash("sha256")
    .update(args.plugin)
    .update("\0")
    .update(args.name)
    .update("\0")
    .update(args.params.threadId)
    .update("\0")
    .update(args.params.sessionId)
    .digest("hex")
    .slice(0, 32);
  return `plugin-task_${digest}`;
}

export function startedPluginTaskIdempotencyKey(args: {
  key: string;
  name: string;
  plugin: string;
}): string {
  const digest = createHash("sha256")
    .update(args.plugin)
    .update("\0")
    .update(args.name)
    .update("\0")
    .update(args.key)
    .digest("hex");
  return `plugin-task-start_${digest}`;
}

export function signPluginTaskQueueMessage(
  app: Pick<BaseContext, "config">,
  message: PluginTaskQueueMessage,
  nowMs = Date.now(),
) {
  return signQueueMessage(
    app.config.secrets.juniorSecret,
    pluginTaskSign,
    message,
    nowMs,
  );
}

function verifyPluginTaskQueueMessage(
  app: Pick<BaseContext, "config">,
  value: unknown,
  nowMs = Date.now(),
) {
  return verifyQueueMessage(
    app.config.secrets.juniorSecret,
    pluginTaskSign,
    value,
    nowMs,
  );
}

function logPluginTaskQueueMessageRejected(
  reason: string,
  metadata: QueueMessageMetadata,
): void {
  logWarn("plugin.task.queue_message.rejected", {
    "app.queue.consumer_group": metadata.consumerGroup,
    "app.queue.delivery_count": metadata.deliveryCount,
    "app.queue.message_id": metadata.messageId,
    "app.queue.reject_reason": reason,
    "app.queue.topic_name": metadata.topicName,
  });
}

interface PluginTaskCallbackOptions {
  app: AppContext;
  events?: AppEventPublisher;
  sendPluginTask?: SendPluginTask;
  showInboxItem?: ShowInboxItem;
}

function pluginTaskCallback(options: PluginTaskCallbackOptions) {
  return queueCallback<PluginTaskQueueMessage>(options.app, {
    maxDeliveries: PLUGIN_TASK_MAX_DELIVERIES,
    onRejected: logPluginTaskQueueMessageRejected,
    retryDelaySeconds: pluginTaskRetryDelaySeconds,
    run: async (message, metadata) => {
      const { processPluginTask } = await import("./task-runner");
      await processPluginTask(message, {
        ...options,
        deliveryCount: metadata.deliveryCount,
      });
    },
    verify: (value) => verifyPluginTaskQueueMessage(options.app, value),
  });
}

export function createVercelPluginTaskSender(
  app: Pick<BaseContext, "config" | "queue">,
): SendPluginTask {
  return async (message, options = {}) => {
    await app.queue.send(
      PLUGIN_TASK_QUEUE_TOPIC,
      signPluginTaskQueueMessage(app, message),
      {
        delaySeconds: options.delaySeconds,
        idempotencyKey:
          "params" in message ? pluginTaskId(message) : options.idempotencyKey,
        retentionSeconds: QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
      },
    );
  };
}

export function createVercelPluginTaskCallback(
  options: PluginTaskCallbackOptions,
): (request: Request) => Promise<Response> {
  return pluginTaskCallback(options).create();
}
