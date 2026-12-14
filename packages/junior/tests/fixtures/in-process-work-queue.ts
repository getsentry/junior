import { AsyncLocalStorage } from "node:async_hooks";
import type {
  ThreadQueueMessage,
  ThreadQueueSendOptions,
  ThreadQueueSendResult,
  ThreadWorkQueue,
} from "@/chat/task-execution/queue";

type Consume = (
  message: ThreadQueueMessage,
  delivery: { messageId: string },
) => Promise<void>;

export interface InProcessWorkQueue extends ThreadWorkQueue {
  connect(consume: Consume): ThreadWorkQueue;
  pending(): Promise<void>[];
  running(): Promise<void>[];
  started(): Promise<void>[];
  latestStartAtMs(): number;
  startDelayedDelivery(): boolean;
  startDueDeliveries(): void;
  waitingDueAtMs(): number | undefined;
  hold(): void;
  release(): void;
  asInput<T>(post: () => Promise<T>): Promise<T>;
  setRequeueHook(
    hook: ((conversationId: string) => Promise<void>) | undefined,
  ): void;
  rejectNextSend(): void;
  sentConversationIds(): string[];
  takeErrors(): unknown[];
  close(): void;
}

export function createInProcessWorkQueue(): InProcessWorkQueue {
  let consume: Consume | undefined;
  let held = false;
  let closed = false;
  let nextMessageId = 0;
  let latestStartAtMs = 0;
  const sentKeys = new Map<string, string>();
  const waiting: Array<() => void> = [];
  const pending = new Set<Promise<void>>();
  const waitingForTime = new Set<Promise<void>>();
  const waitingForDelay = new Set<Promise<void>>();
  const errors: unknown[] = [];
  const sentConversationIds: string[] = [];
  const inDelivery = new AsyncLocalStorage<{ early: boolean }>();
  const delayed = new Set<{
    dueAtMs: number;
    canStartEarly: boolean;
    startNow(early: boolean): void;
  }>();
  let requeueHook: ((conversationId: string) => Promise<void>) | undefined;

  const deliver = (
    message: ThreadQueueMessage,
    messageId: string,
    delayMs: number,
    sender: { early: boolean } | undefined,
  ) => {
    const fromWorker = sender !== undefined;
    const waitsForTime = delayMs > 0 && sender?.early === true;
    if (!waitsForTime) {
      latestStartAtMs = Math.max(latestStartAtMs, Date.now() + delayMs);
    }
    const delivery: Promise<void> = new Promise<void>((resolve) => {
      const start = async (early: boolean) => {
        if (fromWorker) await requeueHook?.(message.conversationId);
        const run = consume;
        if (closed || !run) return;
        await inDelivery.run({ early }, () => run(message, { messageId }));
      };
      const startAndSettle = (early: boolean) => {
        start(early)
          .catch((error: unknown) => {
            errors.push(error);
          })
          .finally(resolve);
      };
      const schedule = () => {
        if (delayMs === 0) {
          setTimeout(() => startAndSettle(false), 0);
          return;
        }
        const wait = {
          dueAtMs: Date.now() + delayMs,
          canStartEarly: !waitsForTime,
          startNow: (early: boolean) => {
            clearTimeout(timer);
            delayed.delete(wait);
            waitingForTime.delete(delivery);
            waitingForDelay.delete(delivery);
            startAndSettle(early);
          },
        };
        const timer = waitsForTime
          ? undefined
          : setTimeout(() => wait.startNow(false), delayMs);
        delayed.add(wait);
      };
      if (held) {
        waiting.push(schedule);
      } else {
        schedule();
      }
    });
    pending.add(delivery);
    if (waitsForTime) waitingForTime.add(delivery);
    if (delayMs > 0) waitingForDelay.add(delivery);
    void delivery.finally(() => pending.delete(delivery));
  };

  let rejectNext = false;
  const queue: InProcessWorkQueue = {
    async send(
      message: ThreadQueueMessage,
      options?: ThreadQueueSendOptions,
    ): Promise<ThreadQueueSendResult> {
      if (rejectNext) {
        rejectNext = false;
        throw new Error("The queue refused the message");
      }
      const key = options?.idempotencyKey;
      const existing = key ? sentKeys.get(key) : undefined;
      if (existing) {
        return { messageId: existing };
      }
      sentConversationIds.push(message.conversationId);
      nextMessageId += 1;
      const messageId = `in-process-${nextMessageId}`;
      if (key) {
        sentKeys.set(key, messageId);
      }
      deliver(
        message,
        messageId,
        Math.max(0, options?.delayMs ?? 0),
        inDelivery.getStore(),
      );
      return { messageId };
    },
    connect(next) {
      consume = next;
      return queue;
    },
    rejectNextSend: () => {
      rejectNext = true;
    },
    pending: () => [...pending],
    running: () => [...pending].filter((each) => !waitingForTime.has(each)),
    started: () => [...pending].filter((each) => !waitingForDelay.has(each)),
    latestStartAtMs: () => latestStartAtMs,
    startDelayedDelivery() {
      if (pending.size !== delayed.size) return false;
      const [next] = [...delayed]
        .filter((wait) => wait.canStartEarly)
        .sort((left, right) => left.dueAtMs - right.dueAtMs);
      if (!next) return false;
      next.startNow(true);
      return true;
    },
    startDueDeliveries() {
      for (const wait of delayed) {
        if (wait.dueAtMs <= Date.now()) wait.startNow(false);
      }
    },
    waitingDueAtMs() {
      const dueTimes = [...delayed]
        .filter((wait) => !wait.canStartEarly)
        .map((wait) => wait.dueAtMs);
      return dueTimes.length > 0 ? Math.min(...dueTimes) : undefined;
    },
    hold() {
      held = true;
    },
    release() {
      held = false;
      for (const schedule of waiting.splice(0)) {
        schedule();
      }
    },
    asInput: (post) => inDelivery.exit(post),
    setRequeueHook(hook) {
      requeueHook = hook;
    },
    sentConversationIds: () => [...sentConversationIds],
    takeErrors: () => errors.splice(0),
    close() {
      closed = true;
      queue.release();
      for (const wait of delayed) wait.startNow(false);
    },
  };
  return queue;
}
