/**
 * Core's Turn queue for the eval agent: the local queue server that runs
 * core's Turns, the delayed work that it holds, and the Conversations that it
 * wakes. Main has no Turn queue.
 */
import type { JuniorAppOptions } from "@/app";
import type { AppContext } from "@/app/context";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { watchCoreQueueDelays } from "@junior-tests/fixtures/core-queue-delays";
import { startCoreTurnQueue } from "@junior-tests/fixtures/core-turn-queue";
import { freeLocalPort } from "@junior-tests/fixtures/local-port";
import { mswServer } from "@junior-tests/msw/server";

/**
 * The queue URL that every deployment of one eval agent sends to. Core's
 * Turn queue is a local queue server on this port.
 */
export async function coreQueueApiUrl(
  engine: NonNullable<JuniorAppOptions["turnEngine"]>,
): Promise<string | undefined> {
  return engine === "core"
    ? `http://127.0.0.1:${await freeLocalPort()}`
    : undefined;
}

/** Start core's Turn queue for the app. Returns undefined on main. */
export async function startEvalCoreQueue(
  appContext: AppContext,
  args: Parameters<typeof startCoreTurnQueue>[1],
) {
  // While held, pushes wait, as main's work queue holds its deliveries, so
  // inputs that arrive meanwhile reach one Turn.
  let held: { gate: Promise<void>; open: () => void } | undefined;
  // Main awaits its requeue hook before it continues a paused Turn, so input
  // that the hook sends reaches the continued run. Pushes wait the same way
  // for the yield hooks that run.
  const yielding = new Set<Promise<void>>();
  const turnQueue = await startCoreTurnQueue(appContext, {
    ...args,
    fetch: async (request) => {
      await held?.gate;
      await Promise.all(yielding);
      return await args.fetch(request);
    },
  });
  if (!turnQueue) return undefined;
  const delays = watchCoreQueueDelays(turnQueue);
  const wakeUrl = new URL(`/api/v3/topic/${TURN_WAKE_TOPIC}`, turnQueue.url);
  const wokenConversationIds: string[] = [];
  let yieldHook: ((conversationId: string) => Promise<void>) | undefined;
  const noteWake = ({ request }: { request: Request }) => {
    if (request.method !== "POST" || request.url !== wakeUrl.href) return;
    // A Turn that runs out of time in a wake sends the next wake with the key
    // `yield:<turnId>:<leaseEpoch>` (core/turn/advance.ts). An ended Turn's
    // key ends in `:ended`, and other wakes start or steer work.
    const key = request.headers.get("vqs-idempotency-key") ?? "";
    const yielded = key.startsWith("yield:") && !key.endsWith(":ended");
    const woken = request
      .clone()
      .json()
      .then(async (body: { conversationId: string }) => {
        wokenConversationIds.push(body.conversationId);
        if (yielded) await yieldHook?.(body.conversationId);
      });
    args.track(woken, request);
    if (yielded) {
      // `track` reports a failed hook; the gate only waits for it to end.
      const gate = woken.then(
        () => undefined,
        () => undefined,
      );
      yielding.add(gate);
      void gate.then(() => yielding.delete(gate));
    }
  };
  mswServer.events.on("request:start", noteWake);
  return {
    dueAtMs: delays.dueAtMs,
    hasRetries: delays.hasRetries,
    retryNow: delays.retryNow,
    /** Hold pushes until `release()`. */
    hold: () => {
      if (held) return;
      let open!: () => void;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      held = { gate, open };
    },
    release: () => {
      held?.open();
      held = undefined;
    },
    /** Call `hook` with the Conversation of each Turn that yields its wake. */
    setYieldHook: (hook: typeof yieldHook) => {
      yieldHook = hook;
    },
    /** The Conversations that core woke, in order. */
    wokenConversationIds: () => wokenConversationIds,
    close: async () => {
      delays.stop();
      mswServer.events.removeListener("request:start", noteWake);
      await turnQueue.close();
    },
  };
}
