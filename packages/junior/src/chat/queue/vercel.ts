import { createHash } from "node:crypto";
import {
  DuplicateMessageError,
  PollingQueueClient,
  QueueClient,
} from "@vercel/queue";
import { getAppContext } from "@/app/context";
import { getChatConfig } from "@/chat/config";
import type {
  QueueConsumer,
  QueueProvider,
  QueueSendOptions,
} from "@/chat/queue/provider";

type QueueClientOptions = ConstructorParameters<typeof QueueClient>[0];

function defaultQueueClientOptions(
  apiUrl: string | undefined,
  deploymentId: string | undefined,
): QueueClientOptions {
  if (apiUrl) {
    // A local queue server does not check tokens. Any token skips the Vercel
    // OIDC lookup, which fails outside Vercel.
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

/** The Vercel Queues clients of an app, and the config they were built from. */
export interface VercelQueueClientCache {
  current?: {
    apiUrl: string | undefined;
    deploymentId: string | undefined;
    clients: VercelQueueClients;
  };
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
  // With a local queue server: in development, `QueueClient.send` also
  // delivers in process, and warns for each message that has no registered
  // handler. The local server delivers instead, so send with
  // `PollingQueueClient`, which does not. `resolveBaseUrl` ignores the region.
  return {
    callbacks: client,
    send: new PollingQueueClient({ ...options, region: "iad1" }).send,
  };
}

// Build on first use, not at import, so env is read when the app runs.
// Build again when the config they were built from changes.
function getVercelQueueClients(): VercelQueueClients {
  const { apiUrl } = getChatConfig().queue;
  const deploymentId = getChatConfig().deployment.id;
  const cache = getAppContext().queueProvider;
  const { current } = cache;
  if (
    current &&
    current.apiUrl === apiUrl &&
    current.deploymentId === deploymentId
  ) {
    return current.clients;
  }
  const clients = vercelQueueClients(apiUrl, deploymentId);
  cache.current = { apiUrl, deploymentId, clients };
  return clients;
}

function visibility(consumer: QueueConsumer) {
  return consumer.visibilityTimeoutSeconds === undefined
    ? {}
    : { visibilityTimeoutSeconds: consumer.visibilityTimeoutSeconds };
}

// Vercel Queues rejects an idempotency key over 256 characters. Keys built
// from nested ids, such as child agent reply ids, can be longer. Send such a
// key as its readable start, `:`, and the hash of the whole key, at exactly the
// limit. The hash is stable, so the same key still drops a second send.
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

/** Queue provider backed by Vercel Queues. */
export const vercelQueueProvider: QueueProvider = {
  // OpenTelemetry has no well-known `messaging.system` value for Vercel Queues.
  messagingSystem: "vercel_queue",
  send: async (topic, payload, options) => {
    try {
      const { messageId } = await getVercelQueueClients().send(
        topic,
        payload,
        withBoundedIdempotencyKey(options),
      );
      return messageId ? { messageId } : {};
    } catch (error) {
      // A known idempotency key means the queue holds the message already, so
      // the send did its job, as the Queues docs and the local server say.
      if (error instanceof DuplicateMessageError) {
        return {};
      }
      throw error;
    }
  },
  // Use a client with the options above. The SDK's top-level
  // `handleCallback` uses a default client that ignores them.
  createCallback: (consumer) =>
    getVercelQueueClients().callbacks.handleCallback(consumer.handler, {
      retry: consumer.retry,
      ...visibility(consumer),
    }),
};
