import pLimit from "p-limit";

export const FAN_OUT_CONCURRENCY = 8;

export async function mapBounded<T, R>(
  items: Iterable<T>,
  fn: (item: T, index: number) => PromiseLike<R> | R,
  concurrency: number = FAN_OUT_CONCURRENCY,
): Promise<R[]> {
  return await pLimit(concurrency).map(items, fn);
}
