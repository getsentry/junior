import { describe, expect, it, vi } from "vitest";
import { createLocalThreadWork } from "@/chat/local/thread-work";

describe("local conversation work", () => {
  it("does not consume a wake before the producer finishes enqueueing it", async () => {
    let processed = false;
    const localWork = createLocalThreadWork(async () => {
      processed = true;
    });

    await localWork.queue.send({
      schemaVersion: 2,
      threadId: "deferred-start",
    });

    expect(processed).toBe(false);
    await localWork.drain();
    expect(processed).toBe(true);
  });

  it("deduplicates accepted wakes by idempotency key", async () => {
    const processed: string[] = [];
    const localWork = createLocalThreadWork(async (message) => {
      processed.push(message.threadId);
    });

    const [first, replay] = await Promise.all([
      localWork.queue.send(
        { schemaVersion: 2, threadId: "replayed" },
        { idempotencyKey: "same-wake" },
      ),
      localWork.queue.send(
        { schemaVersion: 2, threadId: "replayed" },
        { idempotencyKey: "same-wake" },
      ),
    ]);
    await localWork.drain();

    expect(replay).toEqual(first);
    expect(processed).toEqual(["replayed"]);
  });

  it("runs independent conversation wakes concurrently", async () => {
    const started = new Set<string>();
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const localWork = createLocalThreadWork(async (message) => {
      started.add(message.threadId);
      await blocked;
    });

    await Promise.all([
      localWork.queue.send({ schemaVersion: 2, threadId: "first" }),
      localWork.queue.send({ schemaVersion: 2, threadId: "second" }),
    ]);
    const draining = localWork.drain();
    await vi.waitFor(() => {
      expect(started).toEqual(new Set(["first", "second"]));
    });
    release?.();
    await draining;
  });

  it("drains accepted work and follow-up wakes", async () => {
    const processed: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let localWork: ReturnType<typeof createLocalThreadWork>;
    localWork = createLocalThreadWork(async (message) => {
      processed.push(message.threadId);
      if (message.threadId === "first") {
        await firstBlocked;
        await localWork.queue.send({
          schemaVersion: 2,
          threadId: "follow-up",
        });
      }
    });

    await localWork.queue.send({ schemaVersion: 2, threadId: "first" });
    const draining = localWork.drain();
    await vi.waitFor(() => {
      expect(processed).toEqual(["first"]);
    });
    let drained = false;
    void draining.then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    releaseFirst?.();
    await draining;

    expect(processed).toEqual(["first", "follow-up"]);
  });

  it("reports processing failures when drained", async () => {
    const localWork = createLocalThreadWork(async () => {
      throw new Error("local worker failed");
    });

    await expect(
      localWork.queue.send({ schemaVersion: 2, threadId: "failed" }),
    ).resolves.toEqual({
      messageId: "local-conversation-work:1",
    });
    await expect(localWork.drain()).rejects.toThrow("local worker failed");
  });
});
