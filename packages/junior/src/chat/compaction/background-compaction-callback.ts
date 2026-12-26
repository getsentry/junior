import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { logWarn } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import type { QueueMessageMetadata } from "@/queue/contract";
import { processBackgroundCompaction } from "@/chat/compaction/background-compaction";
import {
  type BackgroundCompactionMessage,
  verifyBackgroundCompactionMessage,
} from "@/chat/compaction/background-compaction-queue";

const BACKGROUND_COMPACTION_MAX_DELIVERIES = 3;

function logRejected(reason: string, metadata: QueueMessageMetadata): void {
  logWarn("context_compaction.queue_message.rejected", {
    "app.queue.consumer_group": metadata.consumerGroup,
    "app.queue.delivery_count": metadata.deliveryCount,
    "app.queue.message_id": metadata.messageId,
    "app.queue.reject_reason": reason,
    "app.queue.topic_name": metadata.topicName,
  });
}

function backgroundCompactionCallback(
  app: Pick<BaseContext, "config" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext &
    GatewayProvidersContext,
) {
  return queueCallback<BackgroundCompactionMessage>(app, {
    maxDeliveries: BACKGROUND_COMPACTION_MAX_DELIVERIES,
    onRejected: logRejected,
    run: async (message, metadata) =>
      await processBackgroundCompaction(app, message, {
        enqueuedAtMs: metadata.createdAt.getTime(),
      }),
    verify: (value) => verifyBackgroundCompactionMessage(app, value),
  });
}

export function createVercelBackgroundCompactionCallback(
  app: Pick<BaseContext, "config" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext &
    GatewayProvidersContext,
): (request: Request) => Promise<Response> {
  return backgroundCompactionCallback(app).create();
}
