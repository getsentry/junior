import { afterEach, expect, it, vi } from "vitest";
import { clearSlackPendingReactions } from "@/chat/task-execution/slack-work";
import { getThreadWorkState } from "@/chat/task-execution/store";
import {
  THREAD_ID,
  createThreadWorkSlackHarness,
  createSlackAdapterFixture,
} from "../../fixtures/thread-work";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";
import { useMainTurnEngine } from "../../fixtures/main-turn-engine";

useMainTurnEngine();

useDatabase();

const testApp = useAppContext();

afterEach(async () => {
  vi.restoreAllMocks();
});

it("continues receipt cleanup after an adapter setup failure", async () => {
  const harness = await createThreadWorkSlackHarness(testApp());
  await harness.send();
  await harness.send({ ts: "1712345.0002", threadTs: "1712345.0001" });
  const work = await getThreadWorkState({
    threadId: THREAD_ID,
    state: harness.state,
  });
  expect(work?.execution.pendingMessages).toHaveLength(2);
  const getSlackAdapter = vi
    .fn(createSlackAdapterFixture)
    .mockImplementationOnce(() => {
      throw new Error("Slack adapter unavailable");
    });
  await clearSlackPendingReactions(testApp(), {
    getSlackAdapter,
    messages: work!.execution.pendingMessages,
    state: harness.state,
  });
  expect(slackApiOutbox.reactionRemovals().map((call) => call.params)).toEqual([
    expect.objectContaining({
      channel: "C123",
      timestamp: "1712345.0002",
      name: "eyes",
    }),
  ]);
});
