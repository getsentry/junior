import type { AppContext } from "@/app/context-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFreshAppContext } from "../fixtures/app-context";
import { ACTIVE_LOCK_TTL_MS } from "@/chat/state/locks";
import { createTestMessage } from "../fixtures/slack-harness";
import { resetTestEnv } from "../fixtures/stub-env";

async function loadMemoryStateAdapter(
  env: Record<string, string> = {},
): Promise<AppContext> {
  resetTestEnv({
    JUNIOR_STATE_ADAPTER: "memory",
    ...env,
  });
  vi.resetModules();
  return await installFreshAppContext();
}

/**
 * Contract tests for the real StateAdapter selected by production composition.
 * Durable-queue tests may select memory storage, but they use this same public
 * adapter stack; these checks keep its storage, queue, prefix, and lock behavior
 * equivalent to the Redis-backed production implementation.
 */
describe("state adapter lifecycle and lock lease", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.resetModules();
  });

  it("supports concurrent operations from a cold adapter", async () => {
    const app = await loadMemoryStateAdapter();
    const adapter = app.state;

    await Promise.all([
      adapter.set("cold-key-1", "first"),
      adapter.set("cold-key-2", "second"),
    ]);

    await expect(adapter.get("cold-key-1")).resolves.toBe("first");
    await expect(adapter.get("cold-key-2")).resolves.toBe("second");
  });

  it("lets short locks expire at their requested ttl", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const app = await loadMemoryStateAdapter();
    const adapter = app.state;

    const lock = await adapter.acquireLock("thread-1", 30_000);
    expect(lock).not.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    if (!lock) {
      return;
    }

    await vi.advanceTimersByTimeAsync(31_000);

    const nextLock = await adapter.acquireLock("thread-1", 30_000);
    expect(nextLock).not.toBeNull();
    if (nextLock) {
      await adapter.releaseLock(nextLock);
    }
  });

  it("stops the active-lock heartbeat when the lock is released", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const app = await loadMemoryStateAdapter();
    const adapter = app.state;

    const lock = await adapter.acquireLock("thread-1", ACTIVE_LOCK_TTL_MS);
    expect(lock).not.toBeNull();
    expect(vi.getTimerCount()).toBe(1);

    if (lock) {
      await adapter.releaseLock(lock);
    }

    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps an active lock leased past its initial ttl", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const app = await loadMemoryStateAdapter();
    const adapter = app.state;

    const lock = await adapter.acquireLock("thread-1", ACTIVE_LOCK_TTL_MS);
    expect(lock).not.toBeNull();
    if (!lock) {
      return;
    }

    await vi.advanceTimersByTimeAsync(ACTIVE_LOCK_TTL_MS + 1_000);

    await expect(
      adapter.acquireLock("thread-1", ACTIVE_LOCK_TTL_MS),
    ).resolves.toBeNull();

    await adapter.releaseLock(lock);
  });

  it("stops heartbeating active locks after the configured turn window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const app = await loadMemoryStateAdapter({
      AGENT_TURN_TIMEOUT_MS: "10000",
    });
    const adapter = app.state;

    const lock = await adapter.acquireLock("thread-1", ACTIVE_LOCK_TTL_MS);
    expect(lock).not.toBeNull();
    if (!lock) {
      return;
    }

    await vi.advanceTimersByTimeAsync(181_000);

    const nextLock = await adapter.acquireLock("thread-1", ACTIVE_LOCK_TTL_MS);
    expect(nextLock).not.toBeNull();
    if (nextLock) {
      await adapter.releaseLock(nextLock);
    }
  });

  it("does not heartbeat locks that request a longer explicit ttl", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const app = await loadMemoryStateAdapter();
    const adapter = app.state;

    const lock = await adapter.acquireLock("snapshot-lock", 10 * 60 * 1000);
    expect(lock).not.toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    if (lock) {
      await adapter.releaseLock(lock);
    }
  });

  it("keeps caller-facing lock and queue identifiers unprefixed", async () => {
    const app = await loadMemoryStateAdapter({
      JUNIOR_STATE_KEY_PREFIX: "junior:test:state-adapter-lock",
    });
    const adapter = app.state;

    await adapter.set("logical-key", "stored");
    await expect(adapter.get("logical-key")).resolves.toBe("stored");

    const lock = await adapter.acquireLock("thread-1", 10 * 60 * 1000);
    expect(lock).toMatchObject({ threadId: "thread-1" });
    if (lock) {
      await adapter.releaseLock(lock);
    }

    const entry: Parameters<typeof adapter.enqueue>[1] = {
      enqueuedAt: 0,
      expiresAt: 60_000,
      message: createTestMessage({ id: "entry-1" }),
    };
    await adapter.enqueue("thread-1", entry, 10);
    await expect(adapter.queueDepth("thread-1")).resolves.toBe(1);
    await expect(adapter.dequeue("thread-1")).resolves.toMatchObject({
      message: { id: "entry-1" },
    });
  });
});
