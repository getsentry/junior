export interface QueueMessageMetadata {
  consumerGroup: string;
  createdAt: Date;
  deliveryCount: number;
  messageId: string;
  topicName: string;
}

export type QueueRetryDirective =
  | { acknowledge: true }
  | { afterSeconds: number };

export interface QueueSendOptions {
  delaySeconds?: number | undefined;
  idempotencyKey?: string | undefined;
  retentionSeconds?: number;
}

export interface QueueSendResult {
  messageId?: string;
}

export interface QueueConsumer {
  handler(payload: unknown, metadata: QueueMessageMetadata): Promise<void>;
  retry(
    error: unknown,
    metadata: QueueMessageMetadata,
  ): QueueRetryDirective | undefined;
  visibilityTimeoutSeconds?: number | undefined;
}

export interface QueueProvider {
  readonly messagingSystem: string;
  send(
    topic: string,
    payload: unknown,
    options?: QueueSendOptions,
  ): Promise<QueueSendResult>;
  createCallback(
    consumer: QueueConsumer,
  ): (request: Request) => Promise<Response>;
}
