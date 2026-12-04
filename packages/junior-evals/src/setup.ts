import { beforeEach, inject, vi } from "vitest";
import "./eval-context";

// The product waits 30 seconds after a watched event for more events. An
// eval sends its events as one batch, so the wait only adds time.
// `event-wake-delay.test.ts` in `packages/junior` covers the wait.
vi.mock("@/chat/events/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/chat/events/notification")>()),
  EVENT_WAIT_MS: 0,
}));

const context = inject("juniorEvalContext");
if (!context) {
  throw new Error("Eval global setup did not provide invocation context");
}
const evalContext = context;
process.env["JUNIOR_BASE_URL"] = evalContext.baseUrl;
process.env["JUNIOR_STATE_ADAPTER"] = "redis";
process.env["JUNIOR_STATE_KEY_PREFIX"] = evalContext.stateKeyPrefix;
process.env["REDIS_URL"] = evalContext.redisUrl;

beforeEach(async () => {
  // `stable-setup.ts` set the eval clock of this test. The main process uses
  // the same time when it checks sandbox egress tokens and leases.
  const response = await fetch(evalContext.controlUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${evalContext.controlToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ nowMs: Date.now() }),
  });
  if (!response.ok) {
    throw new Error(
      `Eval egress fixture reset failed with HTTP ${response.status}`,
    );
  }
});

beforeEach(async () => {
  // Redis outlives the Postgres reset of each test, so delete the keys that
  // point at rows of an earlier test. A cached email would point the viewer
  // at a User that no longer exists. A Watch would deliver an Event to a
  // Conversation that no longer exists. Do not flush Redis: tests share the
  // cached Sandbox snapshots in it.
  const [{ loadConfig }, adapter, cache, users, watches, timers] =
    await Promise.all([
      import("@/config"),
      import("@/chat/state/adapter"),
      import("@/chat/state/cache"),
      import("@/chat/identities/user-cache"),
      import("@/chat/events/store"),
      import("@/chat/events/timer-index"),
    ]);
  const state = adapter.createAppState(loadConfig({ env: process.env }));
  try {
    const redisState = await adapter.connectedRedisState(state);
    if (!redisState) throw new Error("Evals need the Redis state adapter");
    const redis = redisState.adapter.getClient();
    const { keyPrefix } = redisState;
    const patterns = [
      `${adapter.redisStateKey(keyPrefix, cache.cacheKeyPrefix(users.USER_CACHE_NAMESPACE))}*`,
      `${adapter.redisStateKey(keyPrefix, watches.WATCH_KEY_PREFIX)}*`,
    ];
    for (const pattern of patterns) {
      // oxlint-disable-next-line no-await-in-loop -- One scan at a time keeps Redis load flat.
      for await (const keys of redis.scanIterator({ MATCH: pattern })) {
        if (keys.length > 0) await redis.del(keys);
      }
    }
    const timerIndex = timers.TIMER_WATCH_INDEX.key;
    await redis.del(keyPrefix ? `${keyPrefix}:${timerIndex}` : timerIndex);
  } finally {
    await state.close();
  }
});
