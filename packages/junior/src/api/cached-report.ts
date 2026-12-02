import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { LogEventName } from "@/chat/log-event-name";
import { logException, withSpan } from "@/chat/logging";
import { cacheKeyPrefix, createCache } from "@/chat/state/cache";
import { withLock } from "@/chat/state/locks";
import type { WaitUntilFn } from "@/handlers/types";

const CACHE_NAMESPACE = "core";
// A report read can take longer than the cache's own 10-second load wait.
// A caller that waits longer than this reads the report itself.
const RELOAD_WAIT_MS = 30_000;

/**
 * Create a reader for one report that is the same for every viewer. A cached
 * report is served until `keepMs` after its read. After `freshMs`, a request
 * also starts a background refresh. With no cached report, one request reads
 * it and the others wait for that read.
 */
export function createCachedReport<T, const N extends string>(source: {
  freshMs: number;
  /** After this, a request reads the report again before it answers. */
  keepMs: number;
  key: string;
  read: (app: AppContext) => Promise<T>;
  refreshFailedEvent: LogEventName<N>;
  schema: z.ZodType<T>;
}): (options: { app: AppContext; waitUntil: WaitUntilFn }) => Promise<T> {
  const cachedSchema = z
    .object({ refreshAtMs: z.number(), report: source.schema })
    .strict();
  type Cached = z.infer<typeof cachedSchema>;

  const loadReport = async (app: AppContext) => ({
    ttlMs: source.keepMs,
    value: {
      refreshAtMs: Date.now() + source.freshMs,
      report: source.schema.parse(await source.read(app)),
    },
  });

  /**
   * Reload the report under one lock. A caller that gets the lock after
   * another reload first reads the entry that it wrote.
   */
  const reload = async (
    app: AppContext,
    usable: (cached: Cached) => boolean,
    waitMs: number,
  ) => {
    const load = () => loadReport(app);
    const cache = createCache(app.state, CACHE_NAMESPACE);
    return await withLock(
      app.state,
      `${cacheKeyPrefix(CACHE_NAMESPACE)}${source.key}:reload`,
      async () => {
        const current = cachedSchema.safeParse(
          await cache.getOrLoad(source.key, load),
        );
        if (current.success && usable(current.data)) return current.data;
        return await cache.getOrLoad<Cached>(source.key, load, {
          refresh: true,
        });
      },
      { waitMs },
    );
  };

  const refresh = (app: AppContext): Promise<void> =>
    withSpan(
      source.key,
      "cache.refresh",
      {},
      async () => {
        try {
          // A request that finds a reload running keeps the stale report.
          await reload(app, (cached) => Date.now() < cached.refreshAtMs, 0);
        } catch (error) {
          logException(error, source.refreshFailedEvent);
        }
      },
      { "cache.key": [source.key] },
    );

  return ({ app, waitUntil }) =>
    // Sentry's cache convention: one `cache.get` span per read, named by key.
    withSpan(
      source.key,
      "cache.get",
      {},
      async (setSpanAttributes) => {
        const parsed = cachedSchema.safeParse(
          await createCache(app.state, CACHE_NAMESPACE).get(source.key),
        );
        const hit = parsed.success;
        let cached: Cached;
        if (parsed.success) {
          cached = parsed.data;
        } else {
          // A missing entry, or one from an older report shape, is read once
          // for all callers.
          const reloaded = await reload(app, () => true, RELOAD_WAIT_MS);
          // The cache only saves work, so a stuck reload must not block this caller.
          cached = reloaded.acquired
            ? reloaded.value
            : (await loadReport(app)).value;
        }
        const now = Date.now();
        const stale = now >= cached.refreshAtMs;
        // Reports are small, so serializing the entry again to size it is cheap.
        setSpanAttributes({
          "cache.hit": hit,
          "cache.item_size": Buffer.byteLength(JSON.stringify(cached)),
          "app.cache.stale": stale,
          "app.cache.age_ms": now - (cached.refreshAtMs - source.freshMs),
        });
        if (stale) {
          waitUntil(() => refresh(app));
        }
        return cached.report;
      },
      { "cache.key": [source.key] },
    );
}
