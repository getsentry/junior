// Main's public Slack search runs with the action token of the mention that
// started the Turn, on each engine, and is disabled without one.
import { describe, expect, it } from "vitest";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
} from "../../msw/handlers/slack-api";

const ACTION_TOKEN = "action-token-parity-1";
const THREAD_TS = "1712345.000100";

/** The tool results in the prompt's last message. */
function toolResults(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.filter((block) => block["type"] === "tool_result");
}

const searchSlack = {
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: {
        tool_name: "slackPublicSearch",
        arguments: { query: "project gizmo" },
      },
    },
  ],
};

function queueSearchResult() {
  queueSlackApiResponse("assistant.search.context", {
    body: {
      ok: true,
      results: {
        messages: [
          {
            author_name: "Ada Lovelace",
            author_user_id: "U123",
            channel_id: "C123",
            channel_name: "announcements",
            message_ts: "1784000000.000100",
            content: "Project Gizmo shipped.",
            is_author_bot: false,
            permalink:
              "https://example.slack.com/archives/C123/p1784000000000100",
          },
        ],
      },
    },
  });
}

describe.each(ENGINES)(
  "public Slack search on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("tools-guardian:slack-public-search", () => {
      it("searches with the mention's action token", async () => {
        const fixture = await createEngineFixture({ engine });
        queueSearchResult();
        fixture.model.reply(searchSlack, "Done.");

        await fixture.mention({
          text: "Find project gizmo.",
          ts: THREAD_TS,
          actionToken: ACTION_TOKEN,
        });
        await fixture.drain();

        const calls = getCapturedSlackApiCalls("assistant.search.context");
        expect(calls.map(({ params }) => params["action_token"])).toEqual([
          ACTION_TOKEN,
        ]);
        const [result] = toolResults(fixture.model.agentPrompts()[1]!);
        expect(result).toMatchObject({ is_error: false });
        expect(String(result?.["content"])).toContain("Project Gizmo shipped.");
        // No tool result gives the model the token.
        expect(JSON.stringify(fixture.model.agentPrompts())).not.toContain(
          ACTION_TOKEN,
        );
      });

      it("is disabled with main's reason when the mention has no token", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(searchSlack, "Done.");

        await fixture.mention({ text: "Find project gizmo.", ts: THREAD_TS });
        await fixture.drain();

        expect(getCapturedSlackApiCalls("assistant.search.context")).toEqual(
          [],
        );
        const [result] = toolResults(fixture.model.agentPrompts()[1]!);
        expect(result).toMatchObject({ is_error: true });
        expect(String(result?.["content"])).toContain(
          "Slack gives a search token only for a new message or mention.",
        );
      });
    });
  },
);

describe("public Slack search on core", { timeout: 30_000 }, () => {
  it("stores the action token only as ciphertext", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    queueSearchResult();
    fixture.model.reply(searchSlack, "Done.");

    await fixture.mention({
      text: "Find project gizmo.",
      ts: THREAD_TS,
      actionToken: ACTION_TOKEN,
    });
    await fixture.drain();

    const [input] = await fixture.turnInputs(fixture.conversationId(THREAD_TS));
    expect(input?.payload["slackActionToken"]).toMatch(/^jenc:v1:/);
    expect(JSON.stringify(input?.payload)).not.toContain(ACTION_TOKEN);
    const events = await fixture.events(fixture.conversationId(THREAD_TS));
    expect(JSON.stringify(events)).not.toContain(ACTION_TOKEN);
  });
});
