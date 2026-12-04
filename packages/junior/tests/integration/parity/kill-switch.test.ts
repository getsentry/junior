// The conversation work kill switch on each engine: with it off, a wake is
// acknowledged and no Turn runs.
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { juniorTurnInbox } from "@/db/schema";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";

const testApp = useAppContext();

describe.each(ENGINES)("Kill switch on %s", { timeout: 60_000 }, (engine) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("turn-lifecycle:kill-switch", () => {
    it("runs no Turn while conversation work is off", async () => {
      vi.stubEnv("JUNIOR_CONVERSATION_WORK_ENABLED", "false");
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Hello.");

      await fixture.mention({ text: "hi", ts: THREAD_TS });
      await fixture.drain();

      expect({
        posts: fixture.slackPosts(THREAD_TS),
        prompts: fixture.model.agentPrompts().length,
      }).toEqual({ posts: [], prompts: 0 });
    });

    // Main's heartbeat skips its recovery (chat/task-execution/heartbeat.ts),
    // and only core's sweep sends wakes, so only core has a send to check.
    it.runIf(engine === "core")(
      "sends no wake from the heartbeat sweep while conversation work is off",
      async () => {
        vi.stubEnv("JUNIOR_CONVERSATION_WORK_ENABLED", "false");
        const fixture = await createEngineFixture({ engine });
        await fixture.mention({ text: "hi", ts: THREAD_TS });
        await fixture.drain();
        // The mention waits unplaced as if its wake was lost an hour ago, so
        // the sweep would wake its Conversation.
        await testApp()
          .sql.db()
          .update(juniorTurnInbox)
          .set({ createdAt: sql`now() - interval '1 hour'` })
          .where(
            eq(
              juniorTurnInbox.conversationId,
              fixture.conversationId(THREAD_TS),
            ),
          );
        const wakes: string[] = [];
        const note = ({ request }: { request: Request }) => {
          if (
            request.method === "POST" &&
            new URL(request.url).pathname.endsWith(`/topic/${TURN_WAKE_TOPIC}`)
          ) {
            wakes.push(request.url);
          }
        };
        mswServer.events.on("request:start", note);
        try {
          await fixture.heartbeat();
          await fixture.drain();
        } finally {
          mswServer.events.removeListener("request:start", note);
        }

        expect(wakes).toEqual([]);
      },
    );
  });
});
