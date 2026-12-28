import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentNameInUseError } from "@/chat/child-agents/errors";
import { spawnChildAgent } from "@/chat/child-agents/create";
import type { ThreadStore } from "@/threads/store";
import {
  prepareSlackParentThread,
  slackSpawnInput,
} from "../fixtures/child-agents";
import { coreTurnInbox } from "@/turn-inputs/ingress";
import { useAppContext } from "../fixtures/app-context";
import { useAcceptingQueue } from "../fixtures/accepting-queue";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

async function spawn(
  threadStore: ThreadStore,
  idempotencyKey: string,
  input: { agentName?: string; parentThreadId?: string } = {},
) {
  const { childThreadId } = await spawnChildAgent(
    testApp(),
    {
      ...slackSpawnInput,
      ...input,
      idempotencyKey,
      input: `Task ${idempotencyKey}.`,
      parentToolCallId: idempotencyKey,
      parentTurnId: idempotencyKey,
    },
    {
      threadStore,
      state: testApp().state,
      turnInbox: coreTurnInbox(testApp()),
    },
  );
  return childThreadId;
}

describe("child agent names", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  it("coalesces a concurrent spawn replay and refuses a second child with the same name", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const { threadStore, fixture } = await prepareSlackParentThread(testApp());
    try {
      const [first, replay] = await Promise.all([
        spawn(threadStore, "same-call", { agentName: "replayed" }),
        spawn(threadStore, "same-call", { agentName: "replayed" }),
      ]);
      expect(replay).toBe(first);

      const contention = await Promise.allSettled([
        spawn(threadStore, "taken-1", { agentName: "taken" }),
        spawn(threadStore, "taken-2", { agentName: "taken" }),
      ]);
      const spawned = contention.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      expect(spawned).toHaveLength(1);
      expect(
        contention.find((result) => result.status === "rejected"),
      ).toMatchObject({ reason: expect.any(AgentNameInUseError) });
    } finally {
      await fixture.close();
    }
  });
});
