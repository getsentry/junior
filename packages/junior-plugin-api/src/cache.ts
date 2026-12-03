/** A loaded value and how long to cache it. */
export interface CacheEntry<T> {
  /** Omit to return the value without caching it, such as for an incomplete response. */
  ttlMs?: number;
  /**
   * Keep the value for a day after its TTL, and return it when a later load
   * throws, such as during a provider outage. Never set it on an answer
   * about access: access must expire with its TTL.
   */
  staleIfError?: boolean;
  /** Must survive JSON serialization. */
  value: T;
}

/**
 * How long a `getOrLoad` load that calls a provider may run. Other callers
 * of the key wait 10 s for it, so a load that ends within this answers them
 * all, and none of them calls the provider too.
 */
export const CACHE_LOAD_TIMEOUT_MS = 8000;

/**
 * Short-lived copies of values that are slow or costly to load, such as
 * provider API reads. Junior can drop an entry at any time. A lost entry only
 * costs a reload, so never keep data here that Junior must not lose. Use
 * `PluginState` for that.
 */
export interface PluginCache {
  /**
   * Return the fresh cached value of `key`, or `undefined`. It never loads
   * or waits on a load. `stale` also returns a `staleIfError` entry past
   * its TTL, as the last good value.
   */
  get<T>(key: string, options?: { stale?: boolean }): Promise<T | undefined>;
  /**
   * Return what `get` returns for each key, in key order, in one round
   * trip. Use it to read the entries of many objects, such as a page of
   * cards.
   */
  getMany<T>(
    keys: readonly string[],
    options?: { stale?: boolean },
  ): Promise<Array<T | undefined>>;
  /**
   * Return the cached value for `key`, or call `load` and cache its result.
   * Concurrent callers share one load. A load that throws is not cached,
   * and it throws to the caller unless a `staleIfError` value is kept.
   * A caller that waits too long for another load gets that kept value, or
   * loads the value itself when there is none. `refresh` ignores the cached
   * value and replaces it.
   */
  getOrLoad<T>(
    key: string,
    load: () => Promise<CacheEntry<T>>,
    options?: { refresh?: boolean },
  ): Promise<T>;
  /**
   * Replace the cached value of `key` with the entry that `next` returns,
   * such as when a provider webhook carries the changed object. `next` gets
   * the cached value, also a stale one, or `undefined` when there is none.
   * Return nothing to keep the entry as it is. The entry's TTL, and its
   * `staleIfError` day, start again.
   */
  update<T>(
    key: string,
    next: (current: T | undefined) => CacheEntry<T> | undefined,
  ): Promise<void>;
  /**
   * Drop the cached value of `key`, so the next read loads it, such as when
   * a provider webhook says that the object moved.
   */
  delete(key: string): Promise<void>;
}
