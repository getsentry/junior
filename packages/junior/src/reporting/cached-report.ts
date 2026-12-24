import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { LogEventName } from "@/chat/log-event-name";
import { logException, withSpan } from "@/chat/logging";
import { cacheKeyPrefix, createCache } from "@/chat/state/cache";
import { withLock } from "@/chat/state/locks";
import type { WaitUntilFn } from "@/wait-until";

const CACHE_NAMESPACE = "core";
const RELOAD_WAIT_MS = 30_000;

export function createCachedReport<
  T,
  const N extends string,
  TApp extends Pick<BaseContext, "state">,
>(source: {
  freshMs: number;
  keepMs: number;
  key: string;
  read: (app: TApp) => Promise<T>;
  refreshFailedEvent: LogEventName<N>;
  schema: z.ZodType<T>;
}): (options: { app: TApp; waitUntil: WaitUntilFn }) => Promise<T> {
  const cachedSchema = z
    .object({ refreshAtMs: z.number(), report: source.schema })
    .strict();
  type Cached = z.infer<typeof cachedSchema>;

  const loadReport = async (app: TApp) => ({
    ttlMs: source.keepMs,
    value: {
      refreshAtMs: Date.now() + source.freshMs,
      report: source.schema.parse(await source.read(app)),
    },
  });

  const reload = async (
    app: TApp,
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

  const refresh = (app: TApp): Promise<void> =>
    withSpan(
      source.key,
      "cache.refresh",
      {},
      async () => {
        try {
          await reload(app, (cached) => Date.now() < cached.refreshAtMs, 0);
        } catch (error) {
          logException(error, source.refreshFailedEvent);
        }
      },
      { "cache.key": [source.key] },
    );

  return ({ app, waitUntil }) =>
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
          const reloaded = await reload(app, () => true, RELOAD_WAIT_MS);
          cached = reloaded.acquired
            ? reloaded.value
            : (await loadReport(app)).value;
        }
        const now = Date.now();
        const stale = now >= cached.refreshAtMs;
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
