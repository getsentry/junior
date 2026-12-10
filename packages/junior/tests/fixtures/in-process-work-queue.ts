/**
 * In-process conversation work queue for fixtures that run a whole app.
 *
 * It replaces the Vercel Queue transport. Each sent message runs through the
 * app's worker after its delay, and messages can run at the same time, as on
 * Vercel. The fixture waits for every delivery before a call returns.
 *
 * The worker also sends messages itself, for example to continue a turn that
 * stopped at its deadline. The queue knows such a message because the worker
 * sends it during a delivery.
 *
 * A delivery only tells the worker to check a Conversation. So the fixture
 * starts a delayed delivery early when nothing else runs, unless the product
 * asked for more time: that one waits for `startDueDeliveries`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  ConversationQueueMessage,
  ConversationQueueSendOptions,
  ConversationQueueSendResult,
  ConversationWorkQueue,
} from "@/chat/task-execution/queue";

type Consume = (
  message: ConversationQueueMessage,
  delivery: { messageId: string },
) => Promise<void>;

/** Queue that the fixture gives to `createApp({ conversationWorkQueue })`. */
export interface InProcessWorkQueue extends ConversationWorkQueue {
  /**
   * Bind the worker of an app. Each `createApp()` call binds its own worker,
   * and later deliveries run on the last one, as after a deploy.
   */
  connect(consume: Consume): ConversationWorkQueue;
  /** Deliveries that are waiting for their delay or running. */
  pending(): Promise<void>[];
  /** Pending deliveries, except those that wait for the clock to move. */
  running(): Promise<void>[];
  /** Deliveries that run or are about to, not ones that wait for a delay. */
  started(): Promise<void>[];
  /** When the last delivery was due to start, or 0 before the first one. */
  latestStartAtMs(): number;
  /**
   * Start the delayed delivery that is due first, now. Returns false when a
   * delivery runs or is held, or when none can start early.
   */
  startDelayedDelivery(): boolean;
  /** Start each delayed delivery whose due time `Date.now()` has passed. */
  startDueDeliveries(): void;
  /** When the first delivery that waits for the clock is due, if any. */
  waitingDueAtMs(): number | undefined;
  /** Hold deliveries until `release()`, so inputs form one mailbox batch. */
  hold(): void;
  release(): void;
  /**
   * Post an input of the test. A progress handler posts input during a
   * delivery, and the app can send a queue message for that input, as it does
   * for a stop. That message is not from the worker.
   */
  asInput<T>(post: () => Promise<T>): Promise<T>;
  /**
   * Called before a delivery starts when the worker sent its message. The
   * delivery waits until the hook finishes.
   */
  setRequeueHook(
    hook: ((conversationId: string) => Promise<void>) | undefined,
  ): void;
  /** Make the next send fail, as a queue that refuses a message. */
  rejectNextSend(): void;
  /** The Conversation of each sent message, in send order. */
  sentConversationIds(): string[];
  /** Failures from deliveries since the last call. */
  takeErrors(): unknown[];
  /** Stop starting deliveries. Running ones finish, and delayed ones end. */
  close(): void;
}

/** Create the fixture's in-process queue. */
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
  // Set while the worker runs a delivery. `early` is true when the delivery
  // started before its delay ended.
  const inDelivery = new AsyncLocalStorage<{ early: boolean }>();
  const delayed = new Set<{
    dueAtMs: number;
    canStartEarly: boolean;
    startNow(early: boolean): void;
  }>();
  let requeueHook: ((conversationId: string) => Promise<void>) | undefined;

  const deliver = (
    message: ConversationQueueMessage,
    messageId: string,
    delayMs: number,
    sender: { early: boolean } | undefined,
  ) => {
    const fromWorker = sender !== undefined;
    // When an early delivery sent this message, the product asked for more
    // time, so the delivery starts only when the clock passes its due time.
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
      message: ConversationQueueMessage,
      options?: ConversationQueueSendOptions,
    ): Promise<ConversationQueueSendResult> {
      if (rejectNext) {
        rejectNext = false;
        throw new Error("The queue refused the message");
      }
      // Vercel Queues drop a repeated idempotency key within retention.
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
      // A pending delivery that does not wait for its delay runs or is held.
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
