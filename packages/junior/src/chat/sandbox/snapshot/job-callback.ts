/** Receive queue messages for Workspace snapshot builds. */
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import type { QueueMessageMetadata } from "@/chat/queue/provider";
import {
  verifyWorkspaceSnapshotJobMessage,
  type WorkspaceSnapshotJobMessage,
} from "./job-queue";

function logWorkspaceSnapshotJobRejected(
  reason: string,
  metadata: QueueMessageMetadata,
): void {
  logWarn("workspace.snapshot.job.queue_message.rejected", {
    "app.queue.consumer_group": metadata.consumerGroup,
    "app.queue.delivery_count": metadata.deliveryCount,
    "app.queue.message_id": metadata.messageId,
    "app.queue.reject_reason": reason,
    "app.queue.topic_name": metadata.topicName,
  });
}

/**
 * Create the HTTP route for snapshot build messages. `run` builds each
 * verified message.
 */
export function createVercelWorkspaceSnapshotJobCallback(
  app: Pick<AppContext, "config" | "queue">,
  run: (message: WorkspaceSnapshotJobMessage) => Promise<void>,
): (request: Request) => Promise<Response> {
  return queueCallback<WorkspaceSnapshotJobMessage>(app, {
    // The saved build enforces its one-hour limit.
    maxDeliveries: null,
    onRejected: logWorkspaceSnapshotJobRejected,
    run,
    verify: (value) => verifyWorkspaceSnapshotJobMessage(app, value),
  }).create();
}
