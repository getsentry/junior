import { createHash } from "node:crypto";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import { BACKGROUND_COMPACTION_QUEUE_TOPIC } from "@/chat/queue/topics";

const backgroundCompactionMessageSchema = z
  .object({
    threadId: z.string().min(1),
    historyVersion: z.number().int().nonnegative(),
    markSeq: z.number().int().nonnegative(),
    job: z.literal("distillation").optional(),
  })
  .strict();

export type BackgroundCompactionMessage = z.output<
  typeof backgroundCompactionMessageSchema
>;

export interface BackgroundCompactionQueue {
  send(message: BackgroundCompactionMessage): Promise<void>;
}

const backgroundCompactionSign = {
  context: "junior.context_compaction_queue.v1",
  schema: backgroundCompactionMessageSchema,
  signatureVersion: "v1" as const,
  parts: (message: BackgroundCompactionMessage) => [
    message.threadId,
    String(message.historyVersion),
    String(message.markSeq),
    ...(message.job ? [message.job] : []),
  ],
};

export function backgroundCompactionId(
  message: BackgroundCompactionMessage,
): string {
  const digest = createHash("sha256")
    .update(message.threadId)
    .update("\0")
    .update(String(message.historyVersion))
    .update("\0")
    .update(String(message.markSeq))
    .update(message.job ? `\0${message.job}` : "")
    .digest("hex")
    .slice(0, 32);
  return `context-compaction_${digest}`;
}

export function verifyBackgroundCompactionMessage(
  app: Pick<BaseContext, "config">,
  value: unknown,
) {
  return verifyQueueMessage(
    app.config.secrets.juniorSecret,
    backgroundCompactionSign,
    value,
  );
}

export function createVercelBackgroundCompactionQueue(
  app: Pick<BaseContext, "config" | "queue">,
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
