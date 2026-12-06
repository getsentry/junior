import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import { useAppContext } from "../fixtures/app-context";
import {
  scheduledWarmup,
  segmentGaps,
  type QueuedApp,
} from "../fixtures/cache-warming-idle";
import { useInProcessQueue } from "../fixtures/in-process-queue";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import { hasJuniorPostgresTestDatabase, useDatabase } from "../fixtures/sql";
import {
  mockTitleModel,
  type TitleModelRequest,
} from "../fixtures/title-model";
import { createTurnHarness, hostTurnTools } from "../fixtures/turn-harness";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
// Cache warming sends to the app's queue; the Turn harness has its own.
const testApp = (): QueuedApp => ({ ...baseApp(), queue: queue() });

// The segment of a person's first Turn in a thread with no pending work.
const SEGMENT = "user:1:none";
const PREFIX_TOKENS = 60_000;

// A reply whose request read a prefix that is worth warming.
function cached(reply: AssistantMessage): AssistantMessage {
  return { ...reply, usage: { ...reply.usage, cacheRead: PREFIX_TOKENS } };
}

const cachedReply = (text: string) =>
  cached(createAssistantMessage({ type: "text", text }));

describe.skipIf(!hasJuniorPostgresTestDatabase())(
  "cache warming of core Turns",
  () => {
    it("warms an idle core Conversation and records the person's return", async () => {
      const app = testApp();
      // People came back after 30 minutes, so the first warmup pays.
      const gapsKey = `junior:cache_warming:gaps:${SEGMENT}`;
      for (let i = 0; i < 20; i++) {
        await app.state.appendToList(gapsKey, 30 * 60_000);
      }
      onTestFinished(() => app.state.delete(gapsKey));
      const harness = await createTurnHarness(app, {
        client: fakeModelClient([
          { type: "message", message: cachedReply("Build 7421 passed.") },
          { type: "message", message: cachedReply("Its checksum is 9f2c.") },
        ]),
      });
      onTestFinished(() => harness.close());

      await harness.send({ text: "Find build 7421." });
      await harness.runUntilIdle();

      const requests: TitleModelRequest[] = [];
      mockTitleModel("", {
        cacheReadTokens: PREFIX_TOKENS,
        onRequest: (request) => requests.push(request),
      });
      const warmup = scheduledWarmup(app);
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
        await runCacheWarmup(app, warmup);
      } finally {
        vi.useRealTimers();
      }
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests[0]?.messages)).toContain(
        "Find build 7421.",
      );

      await harness.send({ text: "And its checksum?" });
      await harness.runUntilIdle();

      expect(await segmentGaps(app, SEGMENT)).toHaveLength(21);
    });

    it("warms after an answer tool ends the core Turn", async () => {
      const app = testApp();
      const harness = await createTurnHarness(app, {
        tools: hostTurnTools(app),
        client: fakeModelClient([
          {
            type: "message",
            message: cached(
              createAssistantMessage({
                type: "toolCall",
                name: "noReply",
                arguments: {},
              }),
            ),
          },
        ]),
      });
      onTestFinished(() => harness.close());

      await harness.send({ text: "Thanks, that is all." });
      await harness.runUntilIdle();

      expect(scheduledWarmup(app)).toMatchObject({
        conversationId: harness.conversationId,
        cycle: 1,
      });
    });
  },
);
