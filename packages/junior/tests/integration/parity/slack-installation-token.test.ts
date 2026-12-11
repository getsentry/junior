// The Slack token of a Turn's own Slack calls in a multi-workspace app: the
// workspace's installation token, as main binds it for the whole Turn.
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_BOT_USER_ID } from "../../fixtures/slack/factories/ids";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
// The engine fixture's Slack workspace.
const SLACK_TEAM_ID = "T123";
const WORKSPACE_TOKEN = "xoxb-workspace-token";
// Not an emoji of the Turn's receipts, so only the tool's call adds it.
const TOOL_EMOJI = "rocket";

describe.each(ENGINES)(
  "Slack installation tokens on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("delivery:slack-tool-installation-token", () => {
      it("calls Slack from a tool with the token of the workspace's installation", async () => {
        // A multi-workspace app has no default bot token. Slack's OAuth
        // install saves each workspace's token, as the Slack adapter reads
        // it.
        vi.stubEnv("SLACK_BOT_TOKEN", "");
        vi.stubEnv("SLACK_BOT_USER_TOKEN", "");
        const fixture = await createEngineFixture({ engine });
        await fixture.state.set(`slack:installation:${SLACK_TEAM_ID}`, {
          botToken: WORKSPACE_TOKEN,
          botUserId: TEST_BOT_USER_ID,
        });
        const tokens: Array<string | null> = [];
        mswServer.use(
          http.post(
            "https://slack.com/api/reactions.add",
            async ({ request }) => {
              const body = await request.clone().text();
              if (body.includes(TOOL_EMOJI)) {
                tokens.push(request.headers.get("authorization"));
              }
              // Falls through to the fixture's reactions.
              return undefined;
            },
          ),
        );
        fixture.model.reply(
          {
            text: "",
            toolCalls: [
              {
                name: "executeTool",
                arguments: {
                  tool_name: "addReaction",
                  arguments: { emoji: TOOL_EMOJI },
                },
              },
            ],
          },
          "Done.",
        );

        await fixture.mention({ text: "react to this", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
        expect(tokens).toEqual([`Bearer ${WORKSPACE_TOKEN}`]);
      });
    });
  },
);
