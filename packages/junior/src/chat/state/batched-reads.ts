import type { StateAdapter } from "chat";
import { getStateValues } from "@/chat/state/adapter";

/** State reads of one request. See `createBatchedReads`. */
export interface BatchedReads {
  /** The stored value of each key, or null, in key order. */
  getMany(keys: readonly string[]): Promise<unknown[]>;
  /** Read `key` again on its next read, such as after a write. */
  forget(key: string): void;
}

/**
 * Read state values for one request, such as a page of cards. Each call
 * reads the keys that the request has not read yet in one round trip, and
 * each key is read once. Use it only for a read that a request may serve
 * from its own copy.
 */
export function createBatchedReads(state: StateAdapter): BatchedReads {
  const values = new Map<string, Promise<unknown>>();
  return {
    async getMany(keys) {
      const unread = [...new Set(keys)].filter((key) => !values.has(key));
      if (unread.length > 0) {
        const read = getStateValues(state, unread);
        for (const [index, key] of unread.entries()) {
          const value = read.then((results) => results[index]);
          values.set(key, value);
          // A failed read is not kept, so a later read tries again.
          value.catch(() => {
            if (values.get(key) === value) values.delete(key);
          });
        }
      }
      const pending: Array<Promise<unknown>> = [];
      for (const key of keys) {
        pending.push(values.get(key) ?? Promise.resolve(null));
      }
      return await Promise.all(pending);
    },
    forget(key) {
      values.delete(key);
    },
  };
}
