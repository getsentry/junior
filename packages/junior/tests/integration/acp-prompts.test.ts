import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAcpThreads } from "@/api/acp/threads";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { createEngineContext } from "@/turn-steps/engine-context";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";
import { createThreadFixture } from "../fixtures/thread";
import { createWaitUntilCollector } from "../fixtures/wait-until";
import { signedInViewer } from "../fixtures/user";

const testApp = useAppContext();

describe("ACP prompts", () => {
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  describe("turn-lifecycle:acp-prompt-exclusive", () => {
    it("refuses a second prompt while the first one's work is open", async () => {
      const configured = patchConfig(testApp(), {
        queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
      });
      const { actor, threadStore, state } =
        await createThreadFixture(configured);
      const threads = createAcpThreads(configured, {
        sql: configured.sql,
        threadStore,
        coreTurns: createEngineContext(configured),
        eventStore: configured.stores.events,
        state,
        waitUntil: createWaitUntilCollector().fn,
      });
      const threadId = `local:acp:${"4".repeat(32)}`;
      const user = await signedInViewer(configured, actor.email);
      await threads.reserve({ threadId, user });
      const prompt = (idempotencyKey: string, text: string) =>
        threads.prompt({
          images: [],
          threadId,
          idempotencyKey,
          text,
          user,
        });

      await expect(prompt("first", "Check the deploy.")).resolves.toEqual(
        expect.objectContaining({ status: "accepted" }),
      );
      await expect(prompt("second", "Do not overlap.")).resolves.toEqual({
        status: "active",
      });
      await expect(prompt("first", "Check the deploy.")).resolves.toEqual(
        expect.objectContaining({ status: "accepted", afterCursor: 0 }),
      );
    });
  });
});
