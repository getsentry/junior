// A reply that a plugin tool posted for Junior, such as a pull request
// comment, on each engine: the transcript shows it once, also when the call
// runs again after its worker died, and the model reads only the provider
// facts.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { toolResults } from "../../fixtures/agent-teams";
import type { AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const COMMENT_URL = "https://forge.example.test/pull/1#comment-7";
const COMMENT_TEXT = "The empty state reuses the skeleton now.";
// Past both engines' worker leases, so the heartbeat takes the work over.
const WORKER_LEASE_GONE_SECONDS = 601;

// Main asks the model again, and core replays the call: either way the call
// has the same id, as a replay of it does.
const COMMENT: AgentStep = {
  text: "",
  toolCalls: [
    { name: "forge_comment", arguments: { body: COMMENT_TEXT }, id: "toolu_c" },
  ],
};

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

/**
 * A forge plugin whose `comment` tool posts a comment and returns it as the
 * tool's reply. The worker dies after the first call, before the Turn saves
 * its result.
 */
function forgePlugin(fixture: () => Fixture) {
  const runs = { count: 0 };
  const plugin = defineJuniorPlugin({
    manifest: { name: "forge", displayName: "Forge", description: "Forge" },
    hooks: {
      tools: () => ({
        comment: definePluginTool({
          exposure: "direct",
          annotations: {
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true,
            readOnlyHint: false,
          },
          outputSchema: pluginToolOutputSchema,
          description: "Comment on the pull request.",
          inputSchema: z.object({ body: z.string() }),
          execute: async (input) => {
            runs.count += 1;
            return {
              target: "comment",
              url: COMMENT_URL,
              reply: { text: input.body, url: COMMENT_URL },
            };
          },
        }),
      }),
      afterToolExecute: async ({ tool }) => {
        if (tool.name !== "forge_comment" || runs.count !== 1) return;
        await fixture().loseWorker();
      },
    },
  });
  return { plugin, runs };
}

describe.each(ENGINES)(
  "plugin tool replies on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("delivery:github-comment-reply-shown-once", () => {
      it("shows a plugin tool's reply once when its call runs again, and keeps it out of the tool result", async () => {
        let fixture!: Fixture;
        const forge = forgePlugin(() => fixture);
        fixture = await createEngineFixture({
          engine,
          plugins: [forge.plugin],
        });
        fixture.model.reply(COMMENT, COMMENT, "Commented.");

        const conversationId = await fixture.webMessage({
          text: "Comment on the PR.",
        });
        await fixture.drain();
        await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
        await fixture.heartbeat();
        await fixture.drain();

        // The call ran again after the worker died.
        expect(forge.runs.count).toBeGreaterThanOrEqual(2);
        const posted = (await fixture.events(conversationId)).filter(
          (event) => event.type === "reply_posted",
        );
        expect(posted.map((event) => event.payload)).toEqual([
          expect.objectContaining({
            plugin: "forge",
            text: COMMENT_TEXT,
            url: COMMENT_URL,
          }),
        ]);
        // The model reads the provider facts, not the text it wrote.
        const results = fixture.model.agentPrompts().flatMap(toolResults);
        expect(results.length).toBeGreaterThan(0);
        for (const result of results) {
          expect(JSON.parse(result)).toEqual({
            target: "comment",
            url: COMMENT_URL,
          });
        }
      });
    });
  },
);
