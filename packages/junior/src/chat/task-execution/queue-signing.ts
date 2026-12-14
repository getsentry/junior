import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
  type QueueVerifyResult,
} from "@/queue/sign";
import { threadQueueMessageSchema, type ThreadQueueMessage } from "./queue";
import type { AppContext } from "@/app/context-types";

const threadQueueSign = {
  context: "junior.conversation_work_queue.v2",
  schema: threadQueueMessageSchema,
  separator: ":",
  signatureVersion: "v2" as const,
  parts: (message: ThreadQueueMessage) => [message.conversationId],
};

export const THREAD_WORK_QUEUE_SIGNATURE_MAX_SKEW_MS =
  QUEUE_SIGNATURE_MAX_AGE_MS;
export type ThreadQueueMessageVerificationResult =
  QueueVerifyResult<ThreadQueueMessage>;

/** Sign a conversation queue payload before it crosses the public callback route. */
export function signThreadQueueMessage(
  app: Pick<AppContext, "config">,
  message: ThreadQueueMessage,
  nowMs = Date.now(),
) {
  return signQueueMessage(
    app.config.secrets.juniorSecret,
    threadQueueSign,
    message,
    nowMs,
  );
}

/** Explain whether a queue payload is verified, rejected, or unavailable. */
export function verifyThreadQueueMessage(
  app: Pick<AppContext, "config">,
  value: unknown,
  nowMs = Date.now(),
): ThreadQueueMessageVerificationResult {
  return verifyQueueMessage(
    app.config.secrets.juniorSecret,
    threadQueueSign,
    value,
    nowMs,
  );
}

/** Verify a signed conversation queue payload from the Vercel Queue callback. */
export function verifySignedThreadQueueMessage(
  app: Pick<AppContext, "config">,
  value: unknown,
  nowMs = Date.now(),
): ThreadQueueMessage | undefined {
  const result = verifyThreadQueueMessage(app, value, nowMs);
  return result.status === "verified" ? result.message : undefined;
}
