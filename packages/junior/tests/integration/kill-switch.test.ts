import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { juniorTurnInbox } from "@/db/schema";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import { mswServer } from "../msw/server";

const THREAD_TS = "1712345.000100";

const testApp = useAppContext();

describe("Kill switch", { timeout: 60_000 }, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("turn-lifecycle:kill-switch", () => {
    it("runs no Turn while conversation work is off", async () => {
      vi.stubEnv("JUNIOR_CONVERSATION_WORK_ENABLED", "false");
      const fixture = await createEngineFixture();
      fixture.model.reply("Hello.");

      await fixture.mention({ text: "hi", ts: THREAD_TS });
      await fixture.drain();

      expect({
        posts: fixture.slackPosts(THREAD_TS),
        prompts: fixture.model.agentPrompts().length,
      }).toEqual({ posts: [], prompts: 0 });
    });

    it("sends no wake from the heartbeat sweep while conversation work is off", async () => {
      vi.stubEnv("JUNIOR_CONVERSATION_WORK_ENABLED", "false");
      const fixture = await createEngineFixture();
      await fixture.mention({ text: "hi", ts: THREAD_TS });
      await fixture.drain();
      await testApp()
        .sql.db()
        .update(juniorTurnInbox)
        .set({ createdAt: sql`now() - interval '1 hour'` })
        .where(eq(juniorTurnInbox.threadId, fixture.threadId(THREAD_TS)));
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
    });
  });
});
