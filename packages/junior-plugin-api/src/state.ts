export interface PluginState {
  delete(key: string): Promise<void>;
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlMs?: number): Promise<void>;
  setIfNotExists(key: string, value: unknown, ttlMs?: number): Promise<boolean>;
  withLock<T>(
    key: string,
    ttlMs: number,
    callback: () => Promise<T>,
    options?: { waitMs?: number },
  ): Promise<PluginLockResult<T>>;
}

export type PluginLockResult<T> =
  | { acquired: false }
  | { acquired: true; value: T };

export interface PluginReadState {
  get<T = unknown>(key: string): Promise<T | undefined>;
}
