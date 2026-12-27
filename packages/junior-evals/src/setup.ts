import { beforeEach, inject } from "vitest";
import "./eval-context";

const context = inject("juniorEvalContext");
if (!context) {
  throw new Error("Eval global setup did not provide invocation context");
}
const evalContext = context;
process.env["JUNIOR_BASE_URL"] = evalContext.baseUrl;
process.env["JUNIOR_STATE_ADAPTER"] = "redis";
process.env["JUNIOR_STATE_KEY_PREFIX"] = evalContext.stateKeyPrefix;
process.env["REDIS_URL"] = evalContext.redisUrl;
process.env["VERCEL_SANDBOX_KEEPALIVE_MS"] = "120000";

beforeEach(async () => {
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
