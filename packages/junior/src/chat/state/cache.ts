import { randomUUID } from "node:crypto";
import type { CacheEntry, PluginCache } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { mapBounded } from "@/core/fan-out";
import type { BatchedReads } from "@/chat/state/batched-reads";
import { withLock } from "@/chat/state/locks";

const MAX_CACHE_KEY_LENGTH = 512;
// A caller that waits longer than this for another load gets the stale
// entry, or loads the value itself.
const LOAD_WAIT_MS = 10_000;
// How long a `staleIfError` entry outlives its TTL as the last good value.
const LAST_GOOD_MS = 24 * 60 * 60 * 1000;
// How long a write without the load lock stays marked. A load that runs
// longer than this can still store a value older than that write.
const WRITE_MARK_TTL_MS = 60 * 60 * 1000;

interface StoredEntry<T> {
  /** Set on `staleIfError` entries: after this time, the entry is stale. */
  freshUntilMs?: number;
  /** When the entry was stored. An entry of an older release has none. */
  storedAtMs?: number;
  value: T;
}

// An entry that `storeEntry` wrote. Its value has the type that was stored.
function isStoredEntry<T>(value: unknown): value is StoredEntry<T> {
  return typeof value === "object" && value !== null && "value" in value;
}

function isFresh(entry: StoredEntry<unknown>): boolean {
  return entry.freshUntilMs === undefined || Date.now() < entry.freshUntilMs;
}

async function storeEntry<T>(
  state: StateAdapter,
  cacheKey: string,
  entry: CacheEntry<T> & { ttlMs: number },
): Promise<void> {
  if (!(entry.ttlMs > 0)) throw new Error("Cache ttlMs must be positive");
  await state.set<StoredEntry<T>>(
    cacheKey,
    entry.staleIfError
      ? {
          freshUntilMs: Date.now() + entry.ttlMs,
          storedAtMs: Date.now(),
          value: entry.value,
        }
      : { value: entry.value },
    entry.staleIfError ? entry.ttlMs + LAST_GOOD_MS : entry.ttlMs,
  );
}

function writeMarkKey(cacheKey: string): string {
  return `${cacheKey}:written`;
}

// The load lock keeps a load that started before this write from replacing
// it. Without the lock, the entry goes, so the next read loads it, and the
// mark tells the running load not to keep its older value.
async function writeUnderLoadLock(
  state: StateAdapter,
  cacheKey: string,
  write: (cacheKey: string) => Promise<void>,
): Promise<void> {
  await state.connect();
  const attempt = await withLock(
    state,
    `${cacheKey}:load`,
    async () => await write(cacheKey),
    { keepAlive: true, waitMs: LOAD_WAIT_MS },
  );
  if (attempt.acquired) return;
  await state.set(writeMarkKey(cacheKey), randomUUID(), WRITE_MARK_TTL_MS);
  await state.delete(cacheKey);
}

/** The prefix of every state key of one cache namespace. */
export function cacheKeyPrefix(namespace: string): string {
  return `junior:cache:${namespace}:`;
}

/**
 * Create a cache in the state adapter under `junior:cache:{namespace}:`.
 * Entries are wrapped, so `null` and `false` values are cache hits. A stale
 * `staleIfError` entry is returned when its reload throws, unless the caller
 * asked for `refresh`, or to a `stale` get. `onStale` then gets the time
 * that it was stored.
 */
export function createCache(
  state: StateAdapter,
  namespace: string,
  hooks: { onStale?(storedAtMs: number): void; reads?: BatchedReads } = {},
): PluginCache {
  // `reads` serves a read outside a load lock from the request's copy, and
  // a write drops that copy. Without it, each key is its own read.
  const readMany = async (cacheKeys: readonly string[]) =>
    hooks.reads
      ? await hooks.reads.getMany(cacheKeys)
      : await mapBounded(cacheKeys, (cacheKey) => state.get(cacheKey));
  const read = async <T>(cacheKey: string) => {
    if (!hooks.reads) return await state.get<StoredEntry<T>>(cacheKey);
    const [hit] = await readMany([cacheKey]);
    return isStoredEntry<T>(hit) ? hit : null;
  };
  // The value of a read entry, as `get` returns it.
  const valueOf = <T>(
    hit: StoredEntry<T> | null | undefined,
    options?: { stale?: boolean },
  ): T | undefined => {
    if (!hit) return undefined;
    if (isFresh(hit)) return hit.value;
    if (!options?.stale) return undefined;
    if (hit.storedAtMs !== undefined) hooks.onStale?.(hit.storedAtMs);
    return hit.value;
  };
  const stateKey = (key: string) => {
    if (!key.trim()) throw new Error("Cache key is required");
    if (key.length > MAX_CACHE_KEY_LENGTH) {
      throw new Error("Cache key exceeds the maximum length");
    }
    return `${cacheKeyPrefix(namespace)}${key}`;
  };
  return {
    async get<T>(
      key: string,
      options?: { stale?: boolean },
    ): Promise<T | undefined> {
      const cacheKey = stateKey(key);
      await state.connect();
      return valueOf(await read<T>(cacheKey), options);
    },
    async getMany<T>(
      keys: readonly string[],
      options?: { stale?: boolean },
    ): Promise<Array<T | undefined>> {
      const cacheKeys = keys.map(stateKey);
      await state.connect();
      const hits = await readMany(cacheKeys);
      return hits.map((hit) =>
        valueOf(isStoredEntry<T>(hit) ? hit : null, options),
      );
    },
    async getOrLoad<T>(
      key: string,
      load: () => Promise<CacheEntry<T>>,
      options?: { refresh?: boolean },
    ): Promise<T> {
      const cacheKey = stateKey(key);
      // Under the load lock, read the stored entry, not the request's copy:
      // another load may have stored it since.
      const cached = async (current: boolean) => {
        if (options?.refresh) return undefined;
        return (
          (current
            ? await state.get<StoredEntry<T>>(cacheKey)
            : await read<T>(cacheKey)) ?? undefined
        );
      };

      // Only a stale `staleIfError` entry is still here after its TTL.
      const stale = (entry: StoredEntry<T>) => {
        if (entry.storedAtMs !== undefined) hooks.onStale?.(entry.storedAtMs);
        return entry.value;
      };

      await state.connect();
      const hit = await cached(false);
      if (hit && isFresh(hit)) return hit.value;

      try {
        const attempt = await withLock(
          state,
          `${cacheKey}:load`,
          async () => {
            const loadedMeanwhile = await cached(true);
            if (loadedMeanwhile && isFresh(loadedMeanwhile)) {
              return loadedMeanwhile.value;
            }
            const mark = await state.get<string>(writeMarkKey(cacheKey));
            const entry = await load();
            if (entry.ttlMs !== undefined) {
              await storeEntry(state, cacheKey, {
                ...entry,
                ttlMs: entry.ttlMs,
              });
              hooks.reads?.forget(cacheKey);
              // A write that could not wait for this load came meanwhile.
              // This value is older than it, so the next read loads again.
              // A mark that is gone only expired, as each write sets a new one.
              const markNow = await state.get<string>(writeMarkKey(cacheKey));
              if (markNow && markNow !== mark) {
                await state.delete(cacheKey);
              }
            }
            return entry.value;
          },
          { keepAlive: true, waitMs: LOAD_WAIT_MS },
        );
        if (attempt.acquired) return attempt.value;
        // A slow load makes every waiter time out together. Loading here too
        // would send them all to the slow provider at once, so a waiter with
        // a stale entry takes it. Without one, the cache only saves work, so
        // a stuck load must not block this caller.
        return hit ? stale(hit) : (await load()).value;
      } catch (error) {
        if (!hit) throw error;
        return stale(hit);
      }
    },
    async update<T>(
      key: string,
      next: (current: T | undefined) => CacheEntry<T> | undefined,
    ): Promise<void> {
      await writeUnderLoadLock(state, stateKey(key), async (cacheKey) => {
        const current = await state.get<StoredEntry<T>>(cacheKey);
        const entry = next(current?.value);
        if (entry?.ttlMs !== undefined) {
          await storeEntry(state, cacheKey, { ...entry, ttlMs: entry.ttlMs });
        }
      });
      hooks.reads?.forget(stateKey(key));
    },
    async delete(key: string): Promise<void> {
      await writeUnderLoadLock(state, stateKey(key), async (cacheKey) => {
        await state.delete(cacheKey);
      });
      hooks.reads?.forget(stateKey(key));
    },
  };
}
