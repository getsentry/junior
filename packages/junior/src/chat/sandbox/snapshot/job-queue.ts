import type { BaseContext } from "@/base-context";
import { createHash } from "node:crypto";
import * as z from "zod";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import { WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC } from "@/chat/queue/topics";

const SIGNATURE_CONTEXT = "junior.workspace_snapshot_queue.v1";
const SIGNATURE_VERSION = "v1" as const;

const workspaceSnapshotJobMessageSchema = z
  .object({
    workspaceId: z.string().uuid(),
    profileHash: z.string().min(1),
  })
  .strict();

export type WorkspaceSnapshotJobMessage = z.output<
  typeof workspaceSnapshotJobMessageSchema
>;

const workspaceSnapshotJobSign = {
  context: SIGNATURE_CONTEXT,
  schema: workspaceSnapshotJobMessageSchema,
  signatureVersion: SIGNATURE_VERSION,
  parts: (message: WorkspaceSnapshotJobMessage) => [
    message.workspaceId,
    message.profileHash,
  ],
};

function jobId(message: WorkspaceSnapshotJobMessage): string {
  const digest = createHash("sha256")
    .update(message.workspaceId)
    .update("\0")
    .update(message.profileHash)
    .digest("hex")
    .slice(0, 32);
  return `workspace-snapshot_${digest}`;
}

export function signWorkspaceSnapshotJobMessage(
  app: Pick<BaseContext, "config">,
  message: WorkspaceSnapshotJobMessage,
  nowMs = Date.now(),
) {
  return signQueueMessage(
    app.config.secrets.juniorSecret,
    workspaceSnapshotJobSign,
    message,
    nowMs,
  );
}

export function verifyWorkspaceSnapshotJobMessage(
  app: Pick<BaseContext, "config">,
  value: unknown,
  nowMs = Date.now(),
) {
  return verifyQueueMessage(
    app.config.secrets.juniorSecret,
    workspaceSnapshotJobSign,
    value,
    nowMs,
  );
}

async function send(
  app: Pick<BaseContext, "config" | "queue">,
  message: WorkspaceSnapshotJobMessage,
  idempotencyKey?: string,
): Promise<void> {
  const options: { idempotencyKey?: string; retentionSeconds: number } = {
    retentionSeconds: QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
  };
  if (idempotencyKey) options.idempotencyKey = idempotencyKey;
  await app.queue.send(
    WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC,
    signWorkspaceSnapshotJobMessage(app, message),
    options,
  );
}

export async function sendWorkspaceSnapshotJob(
  app: Pick<BaseContext, "config" | "queue">,
  message: WorkspaceSnapshotJobMessage,
): Promise<void> {
  await send(app, message, jobId(message));
}

export async function sendNextWorkspaceSnapshotJob(
  app: Pick<BaseContext, "config" | "queue">,
  message: WorkspaceSnapshotJobMessage,
): Promise<void> {
  await send(app, message);
}
