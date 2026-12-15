export interface CacheEntry<T> {
  ttlMs?: number;
  staleIfError?: boolean;
  value: T;
}

export const CACHE_LOAD_TIMEOUT_MS = 8000;

export interface PluginCache {
  get<T>(key: string, options?: { stale?: boolean }): Promise<T | undefined>;
  getMany<T>(
    keys: readonly string[],
    options?: { stale?: boolean },
  ): Promise<Array<T | undefined>>;
  getOrLoad<T>(
    key: string,
    load: () => Promise<CacheEntry<T>>,
    options?: { refresh?: boolean },
  ): Promise<T>;
  update<T>(
    key: string,
    next: (current: T | undefined) => CacheEntry<T> | undefined,
  ): Promise<void>;
  delete(key: string): Promise<void>;
}
