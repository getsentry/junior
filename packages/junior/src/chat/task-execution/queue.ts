import * as z from "zod";

export const THREAD_QUEUE_SCHEMA_VERSION = 2;

export const threadQueueMessageSchema = z
  .object({
    schemaVersion: z.literal(THREAD_QUEUE_SCHEMA_VERSION),
    conversationId: z.string().trim().min(1),
  })
  .strict();

export type ThreadQueueMessage = z.output<typeof threadQueueMessageSchema>;

export type ThreadQueueMessageRejectReason =
  | "expired"
  | "invalid_record"
  | "malformed"
  | "signature_mismatch";

export class ThreadQueueMessageRejectedError extends Error {
  conversationId?: string | undefined;
  reason: ThreadQueueMessageRejectReason;

  constructor(
    reason: ThreadQueueMessageRejectReason,
    message: string,
    options: { conversationId?: string } = {},
  ) {
    super(message);
    this.name = "ConversationQueueMessageRejectedError";
    this.reason = reason;
    this.conversationId = options.conversationId;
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
  conversationId: string,
  nowMs: number,
): string {
  return `${reason}:${conversationId}:${nowMs}`;
}
