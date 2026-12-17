import { randomUUID } from "node:crypto";
import { beforeEach, onTestFinished } from "vitest";
import type {
  QueueConsumer,
  QueueProvider,
  QueueSendOptions,
} from "@/queue/contract";

const DEFAULT_GROUP = "in_process";

const DEFAULT_MAX_DELIVERIES = 100;

export interface QueuedMessage {
  id: string;
  topic: string;
  payload: unknown;
  idempotencyKey?: string;
  delaySeconds?: number;
  deliveryCount: number;
  due: boolean;
}

export interface InProcessQueue extends QueueProvider {
  mount(topic: string, consumer: QueueConsumer, group?: string): void;
  pending(topic?: string): QueuedMessage[];
  delivered(topic?: string): QueuedMessage[];
  deliverNext(
    topic: string,
    group?: string,
  ): Promise<QueuedMessage | undefined>;
  runUntilIdle(
    topic: string,
    options?: { maxDeliveries?: number },
  ): Promise<number>;
  advanceTime(seconds: number): void;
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

export function createInProcessQueue(): InProcessQueue {
  const consumers = new Map<string, Map<string, QueueConsumer>>();
  const pendingMessages: StoredMessage[] = [];
  const deliveredMessages: StoredMessage[] = [];
  const sentKeys = new Set<string>();
  let nowSeconds = 0;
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

  function firstDue(topic: string, group?: string): number | undefined {
    const index = pendingMessages.findIndex(
      (message) =>
        message.topic === topic &&
        (group === undefined || message.group === group) &&
        message.dueAtSeconds <= nowSeconds,
    );
    return index === -1 ? undefined : index;
  }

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
