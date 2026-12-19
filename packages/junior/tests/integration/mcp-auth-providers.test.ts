import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEngineFixture } from "../fixtures/engine";
import { serveMcpServer } from "../fixtures/mcp-http-server";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../msw/handlers/eval-mcp-auth";
import { mswServer } from "../msw/server";

const THREAD_TS = "1712345.000100";
const ASK = "Look up the Q3 budget and the wiki page.";
const WIKI_MCP_URL = "https://wiki.example.test/mcp";

const budgetPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      allowedTools: ["budget-echo"],
    },
  },
});

const wikiPlugin = defineJuniorPlugin({
  manifest: {
    name: "wiki-mcp",
    displayName: "Wiki",
    description: "Wiki pages",
    mcp: { transport: "http", url: WIKI_MCP_URL },
  },
});

const searchBoth = {
  text: "",
  toolCalls: [
    {
      name: "searchMcpTools",
      arguments: { provider: "wiki-mcp", intent: "find the wiki page" },
    },
    {
      name: "searchMcpTools",
      arguments: {
        provider: EVAL_MCP_AUTH_PROVIDER,
        intent: "look up the budget",
      },
    },
  ],
};

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);

async function eventsOf(fixture: Fixture, type: string) {
  return (await fixture.events(fixture.threadId(THREAD_TS))).filter(
    (event) => event.type === type,
  );
}

describe("MCP sign-in for several providers", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:mcp-auth-pause", () => {
    it("sends each provider its own link when one step needs two sign-ins, and reuses the other link after one approval", async () => {
      serveMcpServer(WIKI_MCP_URL, []).requireAuthorization();
      const fixture = await createEngineFixture({
        plugins: [budgetPlugin, wikiPlugin],
      });
      mswServer.use(
        http.post(EVAL_MCP_SERVER_URL, async () => {
          await vi.waitFor(async () =>
            expect(
              await eventsOf(fixture, "authorization_requested"),
            ).not.toEqual([]),
          );
          return undefined;
        }),
      );
      fixture.model.reply(searchBoth, searchBoth);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(links()).toHaveLength(2);
      const sent = await eventsOf(fixture, "authorization_requested");
      const byProvider = new Map(
        sent.map(({ payload }) => [payload["provider"], payload]),
      );
      expect([...byProvider.keys()].sort()).toEqual(
        [EVAL_MCP_AUTH_PROVIDER, "wiki-mcp"].sort(),
      );
      const wiki = byProvider.get("wiki-mcp");
      const budget = byProvider.get(EVAL_MCP_AUTH_PROVIDER);
      expect(wiki!["authSessionId"]).not.toBe(budget!["authSessionId"]);
      const reason = (provider: string) =>
        `auth:mcp:${provider}:${String(wiki!["actorId"])}`;
      const threadId = fixture.threadId(THREAD_TS);
      expect(await fixture.turns(threadId)).toEqual([
        {
          state: "waiting",
          waitReasons: expect.arrayContaining([
            reason("wiki-mcp"),
            reason(EVAL_MCP_AUTH_PROVIDER),
          ]),
        },
      ]);

      await fixture.approve(links()[1]!);
      await fixture.drain();

      expect(links()).toHaveLength(2);
      expect(await eventsOf(fixture, "authorization_requested")).toEqual(sent);
      expect(
        (await eventsOf(fixture, "mcp_provider_connected")).map(
          ({ payload }) => payload["provider"],
        ),
      ).toEqual([EVAL_MCP_AUTH_PROVIDER]);
      expect(await fixture.turns(threadId)).toEqual([
        { state: "waiting", waitReasons: [reason("wiki-mcp")] },
      ]);
    });
  });
});
