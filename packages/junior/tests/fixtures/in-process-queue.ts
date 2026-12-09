// A `QueueProvider` for core's Turn engine tests. It keeps its messages in
// memory, and the test decides when each message is delivered.
//
// Tests use it instead of a real queue because:
// - the test delivers the next message at once, with no polling;
// - a test can check that nothing was sent, with no sleep;
// - delays and Retry-After move on the queue's own clock, which only
//   `advanceTime` moves, so a test does not wait;
// - each test gets a new queue, so tests share no Redis state.
//
// It follows the production contract: each consumer group of a topic gets
// its own copy of each payload with its metadata, a throw goes through
// `consumer.retry()`, and an idempotency key drops a second send.
//
// It does not cover the real provider's wire format, signature expiry or
// visibility timeouts. `tests/integration/turn-wake-queue.test.ts` covers
// those on the local Vercel Queues server.
import { randomUUID } from "node:crypto";
import { beforeEach, onTestFinished } from "vitest";
import type {
  QueueConsumer,
  QueueProvider,
  QueueSendOptions,
} from "@/queue/contract";

// The consumer group of a consumer mounted with no group name.
const DEFAULT_GROUP = "in_process";

// A run that delivers more than this many messages is a loop, not a drain.
const DEFAULT_MAX_DELIVERIES = 100;

/** One message that the in-process queue holds or has delivered. */
export interface QueuedMessage {
  id: string;
  topic: string;
  payload: unknown;
  idempotencyKey?: string;
  /** The delay of the send, in seconds. */
  delaySeconds?: number;
  /** The number of deliveries so far. */
  deliveryCount: number;
  /** True when the queue's clock has passed the message's delay. */
  due: boolean;
}

/** A queue provider whose deliveries the test drives. */
export interface InProcessQueue extends QueueProvider {
  /**
   * Takes the messages of the topic in its own consumer group, which gets a
   * copy of each message sent after it mounts.
   */
  mount(topic: string, consumer: QueueConsumer, group?: string): void;
  /** Messages that wait for a delivery to a group, in send order. */
  pending(topic?: string): QueuedMessage[];
  /**
   * Messages whose last delivery to each group finished or was acknowledged,
   * in order.
   */
  delivered(topic?: string): QueuedMessage[];
  /**
   * Delivers the first due message of the topic to its consumer, or only of
   * `group` when given. Returns `undefined` when no message is due.
   */
  deliverNext(
    topic: string,
    group?: string,
  ): Promise<QueuedMessage | undefined>;
  /**
   * Delivers due messages of the topic until none is left, and returns how
   * many it delivered. Throws when it would deliver more than
   * `maxDeliveries`.
   */
  runUntilIdle(
    topic: string,
    options?: { maxDeliveries?: number },
  ): Promise<number>;
  /** Moves the queue's clock forward, so delayed messages come due. */
  advanceTime(seconds: number): void;
  /** Removes the topic's pending messages, as a queue that gives up on them. */
  drop(topic: string): void;
}

interface StoredMessage {
  id: string;
  topic: string;
  group?: string;
  payload: unknown;
  idempotencyKey?: string;
  delaySeconds?: number;
  createdAt: Date;
  dueAtSeconds: number;
  deliveryCount: number;
}

/** Creates an empty in-process queue with its clock at zero. */
export function createInProcessQueue(): InProcessQueue {
  // The consumer of each group, by topic.
  const consumers = new Map<string, Map<string, QueueConsumer>>();
  const pendingMessages: StoredMessage[] = [];
  const deliveredMessages: StoredMessage[] = [];
  const sentKeys = new Set<string>();
  let nowSeconds = 0;
  // The last error that a consumer threw, for the error of a run that loops.
  let lastError: unknown;

  function view(message: StoredMessage): QueuedMessage {
    return {
      id: message.id,
      topic: message.topic,
      payload: message.payload,
      ...(message.idempotencyKey !== undefined && {
        idempotencyKey: message.idempotencyKey,
      }),
      ...(message.delaySeconds !== undefined && {
        delaySeconds: message.delaySeconds,
      }),
      deliveryCount: message.deliveryCount,
      due: message.dueAtSeconds <= nowSeconds,
    };
  }

  // One view per message, however many groups have a copy of it.
  function onTopic(messages: StoredMessage[], topic?: string) {
    const seen = new Set<string>();
    return messages
      .filter((message) => {
        const first = !seen.has(message.id);
        seen.add(message.id);
        return first && (topic === undefined || message.topic === topic);
      })
      .map(view);
  }

  /** The index of the first pending message of the topic that is due. */
  function firstDue(topic: string, group?: string): number | undefined {
    const index = pendingMessages.findIndex(
      (message) =>
        message.topic === topic &&
        (group === undefined || message.group === group) &&
        message.dueAtSeconds <= nowSeconds,
    );
    return index === -1 ? undefined : index;
  }

  // The group that takes a copy. A copy sent before any group mounted goes
  // to the topic's only group.
  function groupOf(message: StoredMessage): [string, QueueConsumer] {
    const groups = [...(consumers.get(message.topic) ?? [])];
    const mounted =
      message.group === undefined
        ? groups.length === 1
          ? groups[0]
          : undefined
        : groups.find(([group]) => group === message.group);
    if (!mounted) {
      throw new Error(`No consumer group takes ${message.topic}`);
    }
    return mounted;
  }

  async function deliverNext(topic: string, onlyGroup?: string) {
    if (!consumers.has(topic)) {
      throw new Error(`No consumer is mounted on ${topic}`);
    }
    const index = firstDue(topic, onlyGroup);
    if (index === undefined) {
      return undefined;
    }
    const message = pendingMessages[index]!;
    const [group, consumer] = groupOf(message);
    pendingMessages.splice(index, 1);
    message.deliveryCount += 1;
    const metadata = {
      consumerGroup: group,
      createdAt: message.createdAt,
      deliveryCount: message.deliveryCount,
      messageId: message.id,
      topicName: topic,
    };
    try {
      await consumer.handler(message.payload, metadata);
      deliveredMessages.push(message);
    } catch (error) {
      lastError = error;
      const directive = consumer.retry(error, metadata);
      if (directive && "acknowledge" in directive) {
        deliveredMessages.push(message);
      } else if (directive) {
        message.dueAtSeconds = nowSeconds + directive.afterSeconds;
        pendingMessages.splice(index, 0, message);
      } else {
        // Kept for a redelivery, at the head of the topic.
        pendingMessages.splice(index, 0, message);
      }
    }
    return view(message);
  }

  return {
    messagingSystem: "in_process",
    send: (topic: string, payload: unknown, options: QueueSendOptions = {}) => {
      const { delaySeconds, idempotencyKey } = options;
      if (idempotencyKey !== undefined) {
        if (sentKeys.has(idempotencyKey)) {
          return Promise.resolve({});
        }
        sentKeys.add(idempotencyKey);
      }
      const id = randomUUID();
      const createdAt = new Date();
      const groups = [...(consumers.get(topic)?.keys() ?? [])];
      for (const group of groups.length > 0 ? groups : [undefined]) {
        pendingMessages.push({
          id,
          topic,
          ...(group !== undefined && { group }),
          payload,
          ...(idempotencyKey !== undefined && { idempotencyKey }),
          ...(delaySeconds !== undefined && { delaySeconds }),
          createdAt,
          dueAtSeconds: nowSeconds + (delaySeconds ?? 0),
          deliveryCount: 0,
        });
      }
      return Promise.resolve({ messageId: id });
    },
    // The test delivers messages, so nothing pushes to a route.
    createCallback: () => () =>
      Promise.resolve(
        new Response("The in-process queue does not push messages", {
          status: 404,
        }),
      ),
    mount: (topic, consumer, group = DEFAULT_GROUP) => {
      const groups = consumers.get(topic) ?? new Map<string, QueueConsumer>();
      if (groups.has(group)) {
        throw new Error(`${group} already takes ${topic}`);
      }
      consumers.set(topic, groups.set(group, consumer));
    },
    pending: (topic) => onTopic(pendingMessages, topic),
    delivered: (topic) => {
      const waiting = new Set(pendingMessages.map((message) => message.id));
      return onTopic(
        deliveredMessages.filter((message) => !waiting.has(message.id)),
        topic,
      );
    },
    deliverNext,
    runUntilIdle: async (topic, options = {}) => {
      const maxDeliveries = options.maxDeliveries ?? DEFAULT_MAX_DELIVERIES;
      for (let count = 0; ; count += 1) {
        if (firstDue(topic) === undefined) {
          return count;
        }
        if (count === maxDeliveries) {
          throw new Error(
            `${topic} was not idle after ${maxDeliveries} deliveries`,
            { cause: lastError },
          );
        }
        await deliverNext(topic);
      }
    },
    advanceTime: (seconds) => {
      nowSeconds += seconds;
    },
    drop: (topic) => {
      const kept = pendingMessages.filter((message) => message.topic !== topic);
      pendingMessages.splice(0, pendingMessages.length, ...kept);
    },
  };
}

/**
 * Give each test its own in-process queue. Call it at file or describe
 * scope, and keep what it returns: the running test's queue.
 */
export function useInProcessQueue(): () => InProcessQueue {
  let queue: InProcessQueue | undefined;
  beforeEach(() => {
    queue = createInProcessQueue();
    onTestFinished(() => {
      queue = undefined;
    });
  });
  return () => {
    if (!queue) {
      throw new Error("The test queue exists only while a test runs");
    }
    return queue;
  };
}
