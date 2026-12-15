import type { StateAdapter } from "chat";
import { getStateValues } from "@/chat/state/adapter";

export interface BatchedReads {
  getMany(keys: readonly string[]): Promise<unknown[]>;
  forget(key: string): void;
}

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
