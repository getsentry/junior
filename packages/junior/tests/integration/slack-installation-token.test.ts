import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { createEngineFixture } from "../fixtures/engine";
import { TEST_BOT_USER_ID } from "../fixtures/slack/factories/ids";
import { getCapturedSlackApiCalls } from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";

const THREAD_TS = "1712345.000100";
const SLACK_TEAM_ID = "T123";
const WORKSPACE_TOKEN = "xoxb-workspace-token";
const TOOL_EMOJI = "rocket";

describe("Slack installation tokens", { timeout: 30_000 }, () => {
  describe("delivery:slack-tool-installation-token", () => {
    it("calls Slack from a tool with the token of the workspace's installation", async () => {
      vi.stubEnv("SLACK_BOT_TOKEN", "");
      vi.stubEnv("SLACK_BOT_USER_TOKEN", "");
      const fixture = await createEngineFixture();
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
      expect(
        getCapturedSlackApiCalls("chat.postMessage").map(
          ({ headers }) => headers["authorization"],
        ),
      ).toEqual([`Bearer ${WORKSPACE_TOKEN}`]);
    });
  });
});
