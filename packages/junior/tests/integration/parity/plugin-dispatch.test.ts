import {
  defineJuniorPlugin,
  type DispatchResult,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { failFirstThreadWrite } from "../../fixtures/thread-write-fault";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";

const testApp = useAppContext();

const INPUT = "Post snake_case as written.\n- Keep this bullet.";
const REPLY = "Posted as written.";

function dispatchPlugin(runs: number) {
  const results: DispatchResult[] = [];
  let run = 0;
  const plugin = defineJuniorPlugin({
    manifest: { name: "digest", displayName: "Digest", description: "Digest" },
    hooks: {
      async heartbeat(ctx) {
        run += 1;
        if (run > runs) return;
        results.push(
          await ctx.agent.dispatch({
            idempotencyKey: "digest-1",
            destination: {
              platform: "slack",
              teamId: "T123",
              channelId: TEST_CHANNEL_ID,
            },
            destinationVisibility: "public",
            input: INPUT,
            title: "Digest",
          }),
        );
      },
    },
  });
  return { plugin, results };
}

describe.each(ENGINES)(
  "plugin dispatch on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:plugin-dispatch-input", () => {
      it("runs the dispatch once as one input with its exact text, and posts to its Destination", async () => {
        const digest = dispatchPlugin(2);
        const fixture = await createEngineFixture({
          engine,
          plugins: [digest.plugin],
        });
        fixture.model.reply(REPLY);

        await fixture.heartbeat();
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.drain();

        expect(digest.results.map(({ status }) => status)).toEqual([
          "created",
          "already_exists",
        ]);
        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(1);
        expect(
          messageTexts(prompts[0]!).filter((text) => text.includes(INPUT)),
        ).toHaveLength(1);
        expect(fixture.slackMessages()).toEqual([
          { channel: TEST_CHANNEL_ID, text: REPLY },
        ]);
      });

      it("repairs a saved dispatch whose input append failed on the next heartbeat", async () => {
        const digest = dispatchPlugin(1);
        const fixture = await createEngineFixture({
          engine,
          plugins: [digest.plugin],
        });
        fixture.model.reply(REPLY);
        await failFirstThreadWrite(
          testApp().sql,
          `new.conversation_id like 'agent-dispatch:%'`,
        );

        await fixture.heartbeat().catch(() => undefined);
        await fixture.drain();
        const before = fixture.model.agentRequests();
        await fixture.heartbeat();
        await fixture.drain();

        expect(digest.results).toEqual([]);
        expect(before).toBe(0);
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(fixture.slackMessages()).toEqual([
          { channel: TEST_CHANNEL_ID, text: REPLY },
        ]);
      });
    });
  },
);
