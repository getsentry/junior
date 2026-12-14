// An ACP session runs one prompt at a time: a prompt while the Conversation
// has open work is refused, and a retry of the open prompt is not.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAcpThreads } from "@/api/acp/threads";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { createEngineContext } from "@/turn-steps/engine-context";
import { useAppContext } from "../../fixtures/app-context";
import { patchConfig } from "../../fixtures/config";
import { createThreadFixture } from "../../fixtures/thread";
import { ENGINES } from "../../fixtures/engine";
import { signedInViewer } from "../../fixtures/user";

const testApp = useAppContext();

describe.each(ENGINES)("ACP prompts on %s", (engine) => {
  // No consumer runs, so the first prompt's work stays open.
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
        turnEngine: engine,
        queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
      });
      const { actor, conversationStore, queue, state } =
        await createThreadFixture(configured);
      const threads = createAcpThreads(configured, {
        sql: configured.sql,
        conversationStore,
        coreTurns: createEngineContext(configured),
        eventStore: configured.stores.events,
        queue,
        state,
      });
      const threadId = `local:acp:${"4".repeat(32)}`;
      const user = await signedInViewer(configured, actor.email);
      await threads.create({ conversationId: threadId, user });
      const prompt = (idempotencyKey: string, text: string) =>
        threads.prompt({
          conversationId: threadId,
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
      // An exact retry of the open prompt is its duplicate, not a refusal.
      await expect(prompt("first", "Check the deploy.")).resolves.toEqual(
        expect.objectContaining({ status: "accepted", afterCursor: 0 }),
      );
    });
  });
});
