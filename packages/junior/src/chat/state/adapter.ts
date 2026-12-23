import { createMemoryState } from "@chat-adapter/state-memory";
import { createRedisState } from "@chat-adapter/state-redis";
import type { RedisStateAdapter } from "@chat-adapter/state-redis";
import type { Lock, QueueEntry, StateAdapter } from "chat";
import type { ChatConfig } from "@/chat/config";
import { mapBounded } from "@/fan-out";
import { ACTIVE_LOCK_TTL_MS } from "@/chat/state/locks";
import {
  REDIS_STATE_KEY_PREFIX,
  REDIS_STATE_VALUE_KEY_PREFIX,
} from "@/chat/state/redis-keys";
import { readLegacyThreadKeys } from "@/chat/state/legacy-thread-keys";

const ACTIVE_LOCK_HEARTBEAT_MS = 30_000;

function createConnectingStateAdapter(
  open: () => StateAdapter,
): StateAdapter & { close(): void } {
  let current: StateAdapter | undefined;
  let closed = false;
  const base = (): StateAdapter => {
    if (closed) throw new Error("state adapter is closed");
    return (current ??= open());
  };
  const connected = async <T>(
    operation: (adapter: StateAdapter) => Promise<T>,
  ): Promise<T> => {
    const adapter = base();
    await adapter.connect();
    return await operation(adapter);
  };

  return {
    appendToList: (key, value, options) =>
      connected((adapter) => adapter.appendToList(key, value, options)),
    connect: async () => await base().connect(),
    disconnect: async () => await current?.disconnect(),
    close: () => {
      closed = true;
    },
    subscribe: (threadId) =>
      connected((adapter) => adapter.subscribe(threadId)),
    unsubscribe: (threadId) =>
      connected((adapter) => adapter.unsubscribe(threadId)),
    isSubscribed: (threadId) =>
      connected((adapter) => adapter.isSubscribed(threadId)),
    acquireLock: (threadId, ttlMs) =>
      connected((adapter) => adapter.acquireLock(threadId, ttlMs)),
    releaseLock: (lock) => connected((adapter) => adapter.releaseLock(lock)),
    extendLock: (lock, ttlMs) =>
      connected((adapter) => adapter.extendLock(lock, ttlMs)),
    forceReleaseLock: (threadId) =>
      connected((adapter) => adapter.forceReleaseLock(threadId)),
    enqueue: (threadId, entry, maxSize) =>
      connected((adapter) => adapter.enqueue(threadId, entry, maxSize)),
    dequeue: (threadId) => connected((adapter) => adapter.dequeue(threadId)),
    queueDepth: (threadId) =>
      connected((adapter) => adapter.queueDepth(threadId)),
    get: (key) => connected((adapter) => adapter.get(key)),
    getList: (key) => connected((adapter) => adapter.getList(key)),
    set: (key, value, ttlMs) =>
      connected((adapter) => adapter.set(key, value, ttlMs)),
    setIfNotExists: (key, value, ttlMs) =>
      connected((adapter) => adapter.setIfNotExists(key, value, ttlMs)),
    delete: (key) => connected((adapter) => adapter.delete(key)),
  };
}

function createPrefixedStateAdapter(
  base: StateAdapter,
  prefix: string,
): StateAdapter {
  const prefixed = (value: string): string => `${prefix}:${value}`;
  const unprefixed = (value: string): string =>
    value.startsWith(`${prefix}:`) ? value.slice(prefix.length + 1) : value;
  const prefixLock = (lock: Lock): Lock => ({
    ...lock,
    threadId: prefixed(lock.threadId),
  });
  const unprefixLock = (lock: Lock): Lock => ({
    ...lock,
    threadId: unprefixed(lock.threadId),
  });

  return {
    appendToList: (key, value, options) =>
      base.appendToList(prefixed(key), value, options),
    connect: () => base.connect(),
    disconnect: () => base.disconnect(),
    subscribe: (threadId) => base.subscribe(prefixed(threadId)),
    unsubscribe: (threadId) => base.unsubscribe(prefixed(threadId)),
    isSubscribed: (threadId) => base.isSubscribed(prefixed(threadId)),
    acquireLock: async (threadId, ttlMs) => {
      const lock = await base.acquireLock(prefixed(threadId), ttlMs);
      return lock ? unprefixLock(lock) : null;
    },
    releaseLock: (lock) => base.releaseLock(prefixLock(lock)),
    extendLock: async (lock, ttlMs) => {
      const prefixedLock = prefixLock(lock);
      const extended = await base.extendLock(prefixedLock, ttlMs);
      if (extended) {
        lock.expiresAt = prefixedLock.expiresAt;
      }
      return extended;
    },
    forceReleaseLock: (threadId) => base.forceReleaseLock(prefixed(threadId)),
    enqueue: (threadId, entry, maxSize) =>
      base.enqueue(prefixed(threadId), entry, maxSize),
    dequeue: (threadId) => base.dequeue(prefixed(threadId)),
    queueDepth: (threadId) => base.queueDepth(prefixed(threadId)),
    get: (key) => base.get(prefixed(key)),
    getList: (key) => base.getList(prefixed(key)),
    set: (key, value, ttlMs) => base.set(prefixed(key), value, ttlMs),
    setIfNotExists: (key, value, ttlMs) =>
      base.setIfNotExists(prefixed(key), value, ttlMs),
    delete: (key) => base.delete(prefixed(key)),
  };
}

function createQueuedStateAdapter(
  base: StateAdapter,
  options: { activeLockMaxAgeMs: number },
): StateAdapter {
  type LockHeartbeat = {
    inFlight: boolean;
    lock: Lock;
    startedAtMs: number;
    timer: ReturnType<typeof setInterval>;
    ttlMs: number;
  };

  const heartbeats = new Map<string, LockHeartbeat>();

  const shouldHeartbeatLock = (ttlMs: number): boolean =>
    ttlMs === ACTIVE_LOCK_TTL_MS;

  const heartbeatKey = (lock: Lock): string => `${lock.threadId}:${lock.token}`;

  const stopHeartbeatByKey = (key: string): void => {
    const heartbeat = heartbeats.get(key);
    if (!heartbeat) {
      return;
    }
    clearInterval(heartbeat.timer);
    heartbeats.delete(key);
  };

  const stopHeartbeat = (lock: Lock): void => {
    stopHeartbeatByKey(heartbeatKey(lock));
  };

  const stopHeartbeatsForThread = (threadId: string): void => {
    for (const [key, heartbeat] of heartbeats) {
      if (heartbeat.lock.threadId === threadId) {
        stopHeartbeatByKey(key);
      }
    }
  };

  const stopAllHeartbeats = (): void => {
    for (const key of heartbeats.keys()) {
      stopHeartbeatByKey(key);
    }
  };

  const runHeartbeat = async (key: string): Promise<void> => {
    const heartbeat = heartbeats.get(key);
    if (!heartbeat || heartbeat.inFlight) {
      return;
    }

    heartbeat.inFlight = true;
    try {
      if (Date.now() - heartbeat.startedAtMs >= options.activeLockMaxAgeMs) {
        stopHeartbeatByKey(key);
        return;
      }
      const extended = await base.extendLock(heartbeat.lock, heartbeat.ttlMs);
      if (!extended) {
        stopHeartbeatByKey(key);
        return;
      }
      heartbeat.lock.expiresAt = Date.now() + heartbeat.ttlMs;
    } catch {
    } finally {
      const current = heartbeats.get(key);
      if (current === heartbeat) {
        current.inFlight = false;
      }
    }
  };

  const startOrUpdateHeartbeat = (lock: Lock, ttlMs: number): void => {
    const key = heartbeatKey(lock);
    const existing = heartbeats.get(key);
    if (existing) {
      existing.ttlMs = ttlMs;
      return;
    }

    const timer = setInterval(() => {
      void runHeartbeat(key);
    }, ACTIVE_LOCK_HEARTBEAT_MS);
    (timer as { unref?: () => void }).unref?.();
    heartbeats.set(key, {
      inFlight: false,
      lock,
      startedAtMs: Date.now(),
      timer,
      ttlMs,
    });
  };

  const acquireLock = async (
    threadId: string,
    ttlMs: number,
  ): Promise<Lock | null> => {
    const lock = await base.acquireLock(threadId, ttlMs);
    if (lock && shouldHeartbeatLock(ttlMs)) {
      startOrUpdateHeartbeat(lock, ttlMs);
    }
    return lock;
  };

  return {
    appendToList: (key, value, options) =>
      base.appendToList(key, value, options),
    connect: () => base.connect(),
    disconnect: async () => {
      stopAllHeartbeats();
      await base.disconnect();
    },
    subscribe: (threadId) => base.subscribe(threadId),
    unsubscribe: (threadId) => base.unsubscribe(threadId),
    isSubscribed: (threadId) => base.isSubscribed(threadId),
    acquireLock,
    releaseLock: async (lock) => {
      stopHeartbeat(lock);
      await base.releaseLock(lock);
    },
    extendLock: async (lock, ttlMs) => {
      const extended = await base.extendLock(lock, ttlMs);
      if (extended) {
        lock.expiresAt = Date.now() + ttlMs;
        if (shouldHeartbeatLock(ttlMs)) {
          startOrUpdateHeartbeat(lock, ttlMs);
        } else {
          stopHeartbeat(lock);
        }
      } else {
        stopHeartbeat(lock);
      }
      return extended;
    },
    forceReleaseLock: async (threadId) => {
      stopHeartbeatsForThread(threadId);
      await base.forceReleaseLock(threadId);
    },
    enqueue: (threadId: string, entry: QueueEntry, maxSize: number) =>
      base.enqueue(threadId, entry, maxSize),
    dequeue: (threadId: string) => base.dequeue(threadId),
    queueDepth: (threadId: string) => base.queueDepth(threadId),
    get: (key) => base.get(key),
    getList: (key) => base.getList(key),
    set: (key, value, ttlMs) => base.set(key, value, ttlMs),
    setIfNotExists: (key, value, ttlMs) =>
      base.setIfNotExists(key, value, ttlMs),
    delete: (key) => base.delete(key),
  };
}

function withOptionalPrefix(base: StateAdapter, prefix: string | undefined) {
  return prefix ? createPrefixedStateAdapter(base, prefix) : base;
}

export interface AppState extends StateAdapter {
  redis(): RedisStateAdapter | undefined;
  readonly keyPrefix: string | undefined;
  close(): Promise<void>;
}

export function createAppState(
  config: Pick<ChatConfig, "bot" | "state">,
): AppState {
  const activeLockMaxAgeMs = config.bot.turnTimeoutMs + ACTIVE_LOCK_TTL_MS;
  let redis: RedisStateAdapter | undefined;
  const open = (): StateAdapter => {
    if (config.state.adapter === "memory") {
      redis = undefined;
      return withOptionalPrefix(createMemoryState(), config.state.keyPrefix);
    }
    if (!config.state.redisUrl) {
      throw new Error("REDIS_URL is required for durable Slack thread state");
    }
    redis = createRedisState({
      keyPrefix: REDIS_STATE_KEY_PREFIX,
      url: config.state.redisUrl,
    });
    return withOptionalPrefix(redis, config.state.keyPrefix);
  };
  const connecting = createConnectingStateAdapter(open);
  const queued = createQueuedStateAdapter(connecting, { activeLockMaxAgeMs });
  return {
    ...queued,
    get: async (key) => readLegacyThreadKeys(await queued.get(key)),
    getList: async (key) => readLegacyThreadKeys(await queued.getList(key)),
    redis: () => redis,
    keyPrefix: config.state.keyPrefix,
    close: async () => {
      await queued.disconnect();
      connecting.close();
    },
  };
}

function isAppState(state: StateAdapter): state is AppState {
  return "redis" in state && typeof state.redis === "function";
}

export interface ConnectedRedisState {
  adapter: RedisStateAdapter;
  keyPrefix: string | undefined;
}

export async function connectedRedisState(
  state: StateAdapter,
): Promise<ConnectedRedisState | undefined> {
  if (!isAppState(state)) {
    return undefined;
  }
  await state.connect();
  const adapter = state.redis();
  return adapter ? { adapter, keyPrefix: state.keyPrefix } : undefined;
}

export function redisStateKey(
  keyPrefix: string | undefined,
  key: string,
): string {
  return `${REDIS_STATE_VALUE_KEY_PREFIX}${keyPrefix ? `${keyPrefix}:` : ""}${key}`;
}

export async function getStateValues(
  state: StateAdapter,
  keys: readonly string[],
): Promise<unknown[]> {
  if (keys.length === 0) return [];
  const redis = await connectedRedisState(state);
  if (!redis) {
    return await mapBounded(keys, (key) => state.get(key));
  }
  const values = await redis.adapter
    .getClient()
    .mGet(keys.map((key) => redisStateKey(redis.keyPrefix, key)));
  return values.map((value) => {
    if (value === null) return null;
    try {
      return readLegacyThreadKeys(JSON.parse(value) as unknown);
    } catch {
      return value;
    }
  });
}

export async function setStateValues(
  state: StateAdapter,
  entries: ReadonlyArray<{ key: string; value: unknown }>,
  ttlMs: number,
): Promise<void> {
  if (entries.length === 0) return;
  const redis = await connectedRedisState(state);
  if (!redis) {
    await mapBounded(entries, ({ key, value }) => state.set(key, value, ttlMs));
    return;
  }
  const pipeline = redis.adapter.getClient().multi();
  for (const { key, value } of entries) {
    pipeline.set(redisStateKey(redis.keyPrefix, key), JSON.stringify(value), {
      PX: ttlMs,
    });
  }
  await pipeline.execAsPipeline();
}
