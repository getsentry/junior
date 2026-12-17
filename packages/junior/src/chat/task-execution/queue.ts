import * as z from "zod";

export const THREAD_QUEUE_SCHEMA_VERSION = 2;

export const threadQueueMessageSchema = z
  .object({
    schemaVersion: z.literal(THREAD_QUEUE_SCHEMA_VERSION),
    threadId: z.string().trim().min(1),
  })
  .strict();

export type ThreadQueueMessage = z.output<typeof threadQueueMessageSchema>;

export type ThreadQueueMessageRejectReason =
  | "expired"
  | "invalid_record"
  | "malformed"
  | "signature_mismatch";

export class ThreadQueueMessageRejectedError extends Error {
  threadId?: string | undefined;
  reason: ThreadQueueMessageRejectReason;

  constructor(
    reason: ThreadQueueMessageRejectReason,
    message: string,
    options: { threadId?: string } = {},
  ) {
    super(message);
    this.name = "ConversationQueueMessageRejectedError";
    this.reason = reason;
    this.threadId = options.threadId;
  }
}

export function isThreadQueueMessageRejectedError(
  error: unknown,
): error is ThreadQueueMessageRejectedError {
  return error instanceof ThreadQueueMessageRejectedError;
}

export interface ThreadQueueSendOptions {
  delayMs?: number | undefined;
  idempotencyKey?: string;
}

export interface ThreadQueueSendResult {
  messageId?: string;
}

export interface ThreadWorkQueue {
  send(
    message: ThreadQueueMessage,
    options?: ThreadQueueSendOptions,
  ): Promise<ThreadQueueSendResult | void>;
}

export function nudgeIdempotencyKey(
  reason: string,
  threadId: string,
  nowMs: number,
): string {
  return `${reason}:${threadId}:${nowMs}`;
}
