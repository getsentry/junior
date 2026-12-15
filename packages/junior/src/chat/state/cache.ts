import { randomUUID } from "node:crypto";
import type { CacheEntry, PluginCache } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { mapBounded } from "@/fan-out";
import type { BatchedReads } from "@/chat/state/batched-reads";
import { withLock } from "@/chat/state/locks";

const MAX_CACHE_KEY_LENGTH = 512;
const LOAD_WAIT_MS = 10_000;
const LAST_GOOD_MS = 24 * 60 * 60 * 1000;
const WRITE_MARK_TTL_MS = 60 * 60 * 1000;

interface StoredEntry<T> {
  freshUntilMs?: number;
  storedAtMs?: number;
  value: T;
}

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

export function cacheKeyPrefix(namespace: string): string {
  return `junior:cache:${namespace}:`;
}

export function createCache(
  state: StateAdapter,
  namespace: string,
  hooks: { onStale?(storedAtMs: number): void; reads?: BatchedReads } = {},
): PluginCache {
  const readMany = async (cacheKeys: readonly string[]) =>
    hooks.reads
      ? await hooks.reads.getMany(cacheKeys)
      : await mapBounded(cacheKeys, (cacheKey) => state.get(cacheKey));
  const read = async <T>(cacheKey: string) => {
    if (!hooks.reads) return await state.get<StoredEntry<T>>(cacheKey);
    const [hit] = await readMany([cacheKey]);
    return isStoredEntry<T>(hit) ? hit : null;
  };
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
      const cached = async (current: boolean) => {
        if (options?.refresh) return undefined;
        return (
          (current
            ? await state.get<StoredEntry<T>>(cacheKey)
            : await read<T>(cacheKey)) ?? undefined
        );
      };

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
