import { setTimeout as sleep } from "node:timers/promises";
import type { Lock, StateAdapter } from "chat";

export const ACTIVE_LOCK_TTL_MS = 90_000;
export const MUTATION_LOCK_TTL_MS = 10_000;

export async function acquireActiveLock(
  state: StateAdapter,
  threadId: string,
): Promise<Lock | null> {
  return await state.acquireLock(threadId, ACTIVE_LOCK_TTL_MS);
}

type LockAttempt<T> = { acquired: false } | { acquired: true; value: T };

export type LockState = Pick<
  StateAdapter,
  "acquireLock" | "extendLock" | "releaseLock"
>;

export async function withLock<T>(
  state: LockState,
  key: string,
  run: (lock: Lock) => Promise<T>,
  options: {
    keepAlive?: boolean;
    retryMs?: number;
    ttlMs?: number;
    waitMs?: number;
  } = {},
): Promise<LockAttempt<T>> {
  const ttlMs = options.ttlMs ?? ACTIVE_LOCK_TTL_MS;
  const startedAtMs = Date.now();
  let lock: Lock | null;
  /* oxlint-disable no-await-in-loop -- Poll the lock until it is free or the wait ends. */
  while (true) {
    lock = await state.acquireLock(key, ttlMs);
    if (lock) break;
    if (Date.now() - startedAtMs >= (options.waitMs ?? 0)) {
      return { acquired: false };
    }
    await sleep(options.retryMs ?? 25, undefined, { ref: false });
  }
  /* oxlint-enable no-await-in-loop */
  const heartbeat = options.keepAlive
    ? setInterval(
        () => void state.extendLock(lock, ttlMs).catch(() => undefined),
        Math.max(1, Math.floor(ttlMs / 3)),
      )
    : undefined;
  heartbeat?.unref();
  try {
    return { acquired: true, value: await run(lock) };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    await state.releaseLock(lock);
  }
}

export async function fenceLock(
  state: LockState,
  lock: Lock,
  ttlMs = MUTATION_LOCK_TTL_MS,
): Promise<void> {
  if (!(await state.extendLock(lock, ttlMs))) {
    throw new Error(
      `Lock ownership was lost before write for ${lock.threadId}`,
    );
  }
}
