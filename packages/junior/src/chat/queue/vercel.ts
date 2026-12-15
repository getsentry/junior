import { createHash } from "node:crypto";
import {
  DuplicateMessageError,
  PollingQueueClient,
  QueueClient,
} from "@vercel/queue";
import type {
  QueueConsumer,
  QueueProvider,
  QueueSendOptions,
} from "@/queue/contract";

type QueueClientOptions = ConstructorParameters<typeof QueueClient>[0];

function defaultQueueClientOptions(
  apiUrl: string | undefined,
  deploymentId: string | undefined,
): QueueClientOptions {
  if (apiUrl) {
    return {
      deploymentId: null,
      resolveBaseUrl: () => new URL(apiUrl),
      token: "local",
    };
  }
  if (deploymentId) {
    return {};
  }
  return { deploymentId: null };
}

interface VercelQueueClients {
  callbacks: QueueClient;
  send: QueueClient["send"];
}

function vercelQueueClients(
  apiUrl: string | undefined,
  deploymentId: string | undefined,
): VercelQueueClients {
  const options = defaultQueueClientOptions(apiUrl, deploymentId);
  const client = new QueueClient(options);
  if (!options?.resolveBaseUrl) {
    return { callbacks: client, send: client.send };
  }
  return {
    callbacks: client,
    send: new PollingQueueClient({ ...options, region: "iad1" }).send,
  };
}

function visibility(consumer: QueueConsumer) {
  return consumer.visibilityTimeoutSeconds === undefined
    ? {}
    : { visibilityTimeoutSeconds: consumer.visibilityTimeoutSeconds };
}

const MAX_IDEMPOTENCY_KEY_LENGTH = 256;

function withBoundedIdempotencyKey(
  options: QueueSendOptions | undefined,
): QueueSendOptions | undefined {
  const key = options?.idempotencyKey;
  if (!key || key.length <= MAX_IDEMPOTENCY_KEY_LENGTH) {
    return options;
  }
  const digest = createHash("sha256").update(key).digest("hex");
  const prefix = key.slice(0, MAX_IDEMPOTENCY_KEY_LENGTH - digest.length - 1);
  return { ...options, idempotencyKey: `${prefix}:${digest}` };
}

export function createVercelQueueProvider(options: {
  apiUrl: string | undefined;
  deploymentId: string | undefined;
}): QueueProvider {
  let clients: VercelQueueClients | undefined;
  const getClients = (): VercelQueueClients =>
    (clients ??= vercelQueueClients(options.apiUrl, options.deploymentId));
  return {
    messagingSystem: "vercel_queue",
    send: async (topic, payload, sendOptions) => {
      try {
        const { messageId } = await getClients().send(
          topic,
          payload,
          withBoundedIdempotencyKey(sendOptions),
        );
        return messageId ? { messageId } : {};
      } catch (error) {
        if (error instanceof DuplicateMessageError) {
          return {};
        }
        throw error;
      }
    },
    createCallback: (consumer) =>
      getClients().callbacks.handleCallback(consumer.handler, {
        retry: consumer.retry,
        ...visibility(consumer),
      }),
  };
}
