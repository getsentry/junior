/** Key prefix that Junior gives the default Redis state adapter. */
export const REDIS_STATE_KEY_PREFIX = "chat-sdk";

/**
 * The Redis adapter keeps `get` and `set` values as JSON under
 * `{prefix}:cache:{key}`.
 */
export const REDIS_STATE_VALUE_KEY_PREFIX = `${REDIS_STATE_KEY_PREFIX}:cache:`;
