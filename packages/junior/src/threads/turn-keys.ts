// Event keys of a Turn. It imports nothing, so code that only finds a
// Turn's events, such as the stored status, does not load the lifecycle.

/** The idempotency key of a Turn's `turn_started` event. */
export function turnStartedKey(turnId: string): string {
  return `turn:${turnId}:started`;
}
