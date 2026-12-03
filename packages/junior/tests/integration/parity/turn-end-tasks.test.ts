// The work after a Turn ends, on each engine: the plugin session tasks and
// the Conversation's metadata.
import { describe, expect, it } from "vitest";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { sessionTaskPlugin } from "../../fixtures/session-task-plugin";

const THREAD_TS = "1712345.000900";

describe.each(ENGINES)(
  "Turn end tasks on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("delivery:reader-metadata-task", () => {
      it("runs the session tasks and writes the summary after a Turn", async () => {
        const { plugin, runs } = sessionTaskPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [plugin],
        });
        fixture.model.reply("The deploy finished.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();

        const conversationId = fixture.conversationId(THREAD_TS);
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({
          conversationId,
          actor: { platform: "slack", userName: "testuser" },
          source: { kind: "slack", threadTs: fixture.slackTs(THREAD_TS) },
          transcript: [
            {
              role: "user",
              text: "is the deploy done?",
              provenance: { authority: "instruction" },
              isRunActor: true,
            },
            { role: "assistant", text: "The deploy finished." },
          ],
        });
        const metadata = await fixture.conversationMetadata(conversationId);
        expect(metadata?.summary).toBeTruthy();
      });
    });
  },
);
