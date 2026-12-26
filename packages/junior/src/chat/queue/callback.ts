import type { BaseContext } from "@/base-context";
import {
  type QueueConsumer,
  type QueueMessageMetadata,
  type QueueRetryDirective,
} from "@/queue/contract";
import {
  runWithNewTurnRequestDeadline,
  runWithTurnRequestDeadline,
} from "@/chat/queue/request-deadline";
import type { QueueRejectReason, QueueVerifyResult } from "@/queue/sign";

export interface QueueCallbackOptions<Message> {
  maxDeliveries: number | null;
  onRejected(reason: QueueRejectReason, metadata: QueueMessageMetadata): void;
  retryDelaySeconds?: (deliveryCount: number) => number;
  run(message: Message, metadata: QueueMessageMetadata): Promise<void>;
  skip?: (metadata: QueueMessageMetadata) => boolean;
  verify(value: unknown): QueueVerifyResult<Message>;
  visibilityTimeoutSeconds?: number;
}

export function queueCallback<Message>(
  app: Pick<BaseContext, "config" | "queue">,
  options: QueueCallbackOptions<Message>,
) {
  const consume = async (
    message: Message,
    metadata: QueueMessageMetadata,
  ): Promise<void> => {
    if (options.skip?.(metadata)) {
      return;
    }
    await runWithTurnRequestDeadline(app, () => options.run(message, metadata));
  };

  const handler = async (
    value: unknown,
    metadata: QueueMessageMetadata,
  ): Promise<void> => {
    if (options.skip?.(metadata)) {
      return;
    }
    const checked = options.verify(value);
    if (checked.status === "rejected") {
      options.onRejected(checked.reason, metadata);
      return;
    }
    if (checked.status === "unavailable") {
      throw new Error(
        `Queue message verification unavailable: ${checked.reason}`,
      );
    }
    await runWithNewTurnRequestDeadline(app, () =>
      consume(checked.message, metadata),
    );
  };

  const retry = (
    _error: unknown,
    metadata: QueueMessageMetadata,
  ): QueueRetryDirective | undefined => {
    if (
      options.maxDeliveries !== null &&
      metadata.deliveryCount >= options.maxDeliveries
    ) {
      return { acknowledge: true };
    }
    return options.retryDelaySeconds
      ? { afterSeconds: options.retryDelaySeconds(metadata.deliveryCount) }
      : undefined;
  };

  const consumer: QueueConsumer = {
    handler,
    retry,
    visibilityTimeoutSeconds: options.visibilityTimeoutSeconds,
  };

  return {
    consume,
    consumer,
    create: () => app.queue.createCallback(consumer),
  };
}
