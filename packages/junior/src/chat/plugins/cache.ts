import type { PluginCache } from "@sentry/junior-plugin-api";
import type { BatchedReads } from "@/chat/state/batched-reads";
import { createCache } from "@/chat/state/cache";
import { getStateAdapter } from "@/chat/state/adapter";

/**
 * Create the cache scoped to one plugin. `onStale` gets the time that a
 * `staleIfError` entry served after its TTL was stored. `reads` shares the
 * reads of one request, such as a page of cards.
 */
export function createPluginCache(
  plugin: string,
  onStale?: (storedAtMs: number) => void,
  reads?: BatchedReads,
): PluginCache {
  const cache = () =>
    createCache(getStateAdapter(), `plugin:${plugin}`, {
      ...(onStale ? { onStale } : undefined),
      ...(reads ? { reads } : undefined),
    });
  return {
    async get(key, options) {
      return await cache().get(key, options);
    },
    async getMany(keys, options) {
      return await cache().getMany(keys, options);
    },
    async getOrLoad(key, load, options) {
      return await cache().getOrLoad(key, load, options);
    },
    async update(key, next) {
      await cache().update(key, next);
    },
    async delete(key) {
      await cache().delete(key);
    },
  };
}
