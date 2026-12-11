import * as z from "zod";

export const THREAD_QUEUE_SCHEMA_VERSION = 2;

/** Validate the v2 conversation work hint sent through Vercel Queue. */
export const threadQueueMessageSchema = z
  .object({
    schemaVersion: z.literal(THREAD_QUEUE_SCHEMA_VERSION),
    conversationId: z.string().trim().min(1),
  })
  .strict();

/** Conversation work hint accepted by the queue callback and worker. */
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

/** Return whether an error means the queue message was permanently rejected. */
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

/**
 * External transport for wake-up hints. Durable work stays in the mailbox;
 * transports only need to accept one hint and may return a provider message id.
 */
export interface ThreadWorkQueue {
  send(
    message: ThreadQueueMessage,
    options?: ThreadQueueSendOptions,
  ): Promise<ThreadQueueSendResult | void>;
}

/** Build the idempotency key of a wake that one worker event sends. */
export function nudgeIdempotencyKey(
  reason: string,
  conversationId: string,
  nowMs: number,
): string {
  return `${reason}:${conversationId}:${nowMs}`;
}
