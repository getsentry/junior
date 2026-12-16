import type { JuniorAppOptions } from "@/app";
import type { AppContext } from "@/app/context";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { watchCoreQueueDelays } from "@junior-tests/fixtures/core-queue-delays";
import { startCoreTurnQueue } from "@junior-tests/fixtures/core-turn-queue";
import { freeLocalPort } from "@junior-tests/fixtures/local-port";
import { mswServer } from "@junior-tests/msw/server";

export async function coreQueueApiUrl(
  engine: NonNullable<JuniorAppOptions["turnEngine"]>,
): Promise<string | undefined> {
  return engine === "core"
    ? `http://127.0.0.1:${await freeLocalPort()}`
    : undefined;
}

export async function startEvalCoreQueue(
  appContext: AppContext,
  args: Parameters<typeof startCoreTurnQueue>[1],
) {
  let held: { gate: Promise<void>; open: () => void } | undefined;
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
    setYieldHook: (hook: typeof yieldHook) => {
      yieldHook = hook;
    },
    wokenConversationIds: () => wokenConversationIds,
    close: async () => {
      delays.stop();
      mswServer.events.removeListener("request:start", noteWake);
      await turnQueue.close();
    },
  };
}
