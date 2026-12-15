import type { QueueConsumer, QueueMessageMetadata } from "@/queue/contract";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  type QueueSignConfig,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import type {
  EngineContext,
  EngineLogger,
  EngineQueue,
} from "@/core/engine-context";
import type { SpanAttributes, TraceContext } from "@/core/telemetry";

const VISIBILITY_TIMEOUT_BUFFER_SECONDS = 30;

type Signed = { traceContext?: TraceContext };

export function signedTopic<Message extends object>(def: {
  topic: string | ((queue: EngineQueue) => string);
  sign: QueueSignConfig<Message & Signed, "v1">;
  onRejected: (
    attributes: Record<string, string | number>,
    log: EngineLogger,
  ) => void;
  attributes: (message: Message) => SpanAttributes;
}) {
  const publish = async (
    {
      queue,
      queueSecret,
      tracer,
    }: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
    message: Message,
    options: { delayMs?: number; idempotencyKey?: string } = {},
  ): Promise<void> => {
    const topic = typeof def.topic === "string" ? def.topic : def.topic(queue);
    await tracer.withSpan(
      "queue.publish",
      {
        ...def.attributes(message),
        "messaging.destination.name": topic,
        "messaging.system": queue.messagingSystem,
      },
      async (span) => {
        const traceContext = tracer.activeTraceContext();
        const payload = signQueueMessage(
          queueSecret,
          def.sign,
          traceContext ? { ...message, traceContext } : message,
        );
        span.setAttribute(
          "messaging.message.body.size",
          Buffer.byteLength(JSON.stringify(payload)),
        );
        const result = await queue.send(topic, payload, {
          delaySeconds:
            options.delayMs && options.delayMs > 0
              ? Math.ceil(options.delayMs / 1000)
              : undefined,
          idempotencyKey: options.idempotencyKey,
          retentionSeconds: QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
        });
        if (result.messageId) {
          span.setAttribute("messaging.message.id", result.messageId);
        }
      },
    );
  };

  const consumer = (
    {
      queue,
      leaseMs,
      queueSecret,
      log,
      tracer,
    }: Pick<
      EngineContext,
      "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
    >,
    run: (
      message: Message & Signed,
      metadata: QueueMessageMetadata,
    ) => Promise<void>,
    {
      skip,
    }: {
      skip?: (metadata: QueueMessageMetadata) => boolean;
    } = {},
  ): QueueConsumer => ({
    handler: async (value, metadata) => {
      if (skip?.(metadata)) {
        return;
      }
      const checked = verifyQueueMessage(queueSecret, def.sign, value);
      if (checked.status === "rejected") {
        def.onRejected(
          {
            "app.queue.consumer_group": metadata.consumerGroup,
            "app.queue.delivery_count": metadata.deliveryCount,
            "app.queue.message_id": metadata.messageId,
            "app.queue.reject_reason": checked.reason,
            "app.queue.topic_name": metadata.topicName,
          },
          log,
        );
        return;
      }
      if (checked.status === "unavailable") {
        throw new Error(
          `Queue message verification unavailable: ${checked.reason}`,
        );
      }
      const message = checked.message;
      await tracer.withSpan(
        "queue.process",
        {
          ...def.attributes(message),
          "messaging.destination.name": metadata.topicName,
          "messaging.system": queue.messagingSystem,
          "messaging.message.id": metadata.messageId,
          "messaging.message.receive.latency":
            Date.now() - metadata.createdAt.getTime(),
          "messaging.message.retry.count": metadata.deliveryCount - 1,
        },
        () => run(message, metadata),
        {
          links: message.traceContext ? [message.traceContext] : [],
          newTrace: true,
        },
      );
    },
    retry: () => undefined,
    visibilityTimeoutSeconds:
      leaseMs / 1000 + VISIBILITY_TIMEOUT_BUFFER_SECONDS,
  });

  return { publish, consumer };
}
