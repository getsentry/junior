/**
 * Messages of background compaction jobs.
 *
 * A message names one `compaction_requested` event. The event log holds the
 * request, and the State adapter holds the request snapshot, so the message
 * stays small.
 */
import { createHash } from "node:crypto";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/chat/queue/sign";
import { BACKGROUND_COMPACTION_QUEUE_TOPIC } from "@/chat/queue/topics";

const backgroundCompactionMessageSchema = z
  .object({
    conversationId: z.string().min(1),
    historyVersion: z.number().int().nonnegative(),
    markSeq: z.number().int().nonnegative(),
  })
  .strict();

/** One background compaction job: the request that it prepares a summary for. */
export type BackgroundCompactionMessage = z.output<
  typeof backgroundCompactionMessageSchema
>;

/** Sends background compaction jobs. Tests and evals can run them in process. */
export interface BackgroundCompactionQueue {
  send(message: BackgroundCompactionMessage): Promise<void>;
}

const backgroundCompactionSign = {
  context: "junior.context_compaction_queue.v1",
  schema: backgroundCompactionMessageSchema,
  signatureVersion: "v1" as const,
  parts: (message: BackgroundCompactionMessage) => [
    message.conversationId,
    String(message.historyVersion),
    String(message.markSeq),
  ],
};

/** Stable id of one request, for event, snapshot, and delivery dedupe. */
export function backgroundCompactionId(
  message: BackgroundCompactionMessage,
): string {
  const digest = createHash("sha256")
    .update(message.conversationId)
    .update("\0")
    .update(String(message.historyVersion))
    .update("\0")
    .update(String(message.markSeq))
    .digest("hex")
    .slice(0, 32);
  return `context-compaction_${digest}`;
}

/** Check that a recent queue message came from Junior. */
export function verifyBackgroundCompactionMessage(
  app: Pick<AppContext, "config">,
  value: unknown,
) {
  return verifyQueueMessage(
    app.config.secrets.juniorSecret,
    backgroundCompactionSign,
    value,
  );
}

/** Create the production background compaction queue on the app queue. */
export function createVercelBackgroundCompactionQueue(
  app: Pick<AppContext, "config" | "queue">,
): BackgroundCompactionQueue {
  return {
    send: async (message) => {
      await app.queue.send(
        BACKGROUND_COMPACTION_QUEUE_TOPIC,
        signQueueMessage(
          app.config.secrets.juniorSecret,
          backgroundCompactionSign,
          message,
        ),
        {
          idempotencyKey: backgroundCompactionId(message),
          retentionSeconds: QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
        },
      );
    },
  };
}
