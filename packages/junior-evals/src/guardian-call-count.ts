/**
 * Temporary: counts the Guardian model calls and the reviewed actions of one
 * eval case, for the fair live run. Removed with the workflow change.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { completeObject } from "@/chat/core-model";

interface CallCount {
  calls: number;
  reviews: number;
}

const counts = new AsyncLocalStorage<CallCount>();

/** `completeObject`, counted for the case that runs it. */
export const countedCompleteObject: typeof completeObject = (args) => {
  const count = counts.getStore();
  if (count) count.calls += 1;
  return completeObject(args);
};

/** Count `actions` reviewed actions for the case that runs it. */
export function countReviews(actions: number): void {
  const count = counts.getStore();
  if (count) count.reviews += actions;
}

/** Run `fn` and return its result with its model calls and reviews. */
export async function withCallCount<T>(
  fn: () => Promise<T>,
): Promise<{ value: T } & CallCount> {
  const count = { calls: 0, reviews: 0 };
  const value = await counts.run(count, fn);
  return { value, ...count };
}
