/** Collect a burst in one fixed window from the first update. */
export function leadUpdateWaitMs(eventWaitMs: number): number {
  return Math.min(2_000, eventWaitMs);
}
