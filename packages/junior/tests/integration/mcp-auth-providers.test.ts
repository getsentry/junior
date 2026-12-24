import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadPendingMessagesReportSchema } from "@/threads/schema/pending-messages";
import {
  deleteWebAuthorization,
  getWebAuthorization,
} from "@/threads/web-authorization";
import { createEngineFixture } from "../fixtures/engine";
import { evalOAuthPlugin } from "../fixtures/eval-oauth-plugin";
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
      name: "searchTools",
      arguments: { source: "mcp:wiki-mcp", intent: "find the wiki page" },
    },
    {
      name: "searchTools",
      arguments: {
        source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
        intent: "look up the budget",
      },
    },
  ],
};

const searchBudget = {
  text: "",
  toolCalls: [
    {
      name: "searchTools",
      arguments: {
        source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
        intent: "look up the budget",
      },
    },
  ],
};

const searchAndList = {
  text: "",
  toolCalls: [
    {
      name: "searchTools",
      arguments: {
        source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
        intent: "look up the budget",
      },
    },
    { name: "evalOauth_issues", arguments: {} },
  ],
};

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function webCards(fixture: Fixture, threadId: string) {
  const response = await fixture.webRequest(
    `/api/threads/${encodeURIComponent(threadId)}/queued-messages`,
    { method: "GET" },
  );
  return (
    threadPendingMessagesReportSchema.parse(await response.json())
      .authorizations ?? []
  );
}

const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);

const notices = (fixture: Fixture) =>
  fixture
    .slackPosts(THREAD_TS)
    .filter((text) => text.includes("I sent you a private link"));

async function eventsOf(
  fixture: Fixture,
  type: string,
  threadId = fixture.threadId(THREAD_TS),
) {
  return (await fixture.events(threadId)).filter(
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
      expect(notices(fixture)).toHaveLength(2);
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
      expect(notices(fixture)).toHaveLength(2);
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

    it("still shows a dashboard card that main stored before the deploy, and clears it on approval", async () => {
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      fixture.model.reply(searchBudget, "Done.");
      const threadId = await fixture.webMessage({ text: ASK });
      await fixture.drain();
      const [requested] = await eventsOf(
        fixture,
        "authorization_requested",
        threadId,
      );
      const target = {
        actorId: String(requested!.payload["actorId"]),
        threadId,
        turnId: String(requested!.payload["turnId"]),
        kind: "mcp" as const,
        provider: EVAL_MCP_AUTH_PROVIDER,
      };
      const card = await getWebAuthorization(fixture, target);
      await deleteWebAuthorization(fixture, target);
      const { kind: _kind, provider: _provider, ...mainCard } = card!;
      await fixture.state.set(
        `junior:web_authorization:v1:${threadId}:${target.actorId}`,
        JSON.stringify(mainCard),
        mainCard.expiresInMs,
      );

      expect(await webCards(fixture, threadId)).toEqual([
        {
          authorizationUrl: card!.authorizationUrl,
          completionText: card!.completionText,
          label: card!.label,
        },
      ]);

      await fixture.approve(card!.authorizationUrl);
      await fixture.drain();

      expect(await webCards(fixture, threadId)).toEqual([]);
      expect(await eventsOf(fixture, "turn_completed", threadId)).toHaveLength(
        1,
      );
    });

    it("shows a dashboard card for each pending sign-in until its own link expires, and keeps the other card after one approval", async () => {
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      const fixture = await createEngineFixture({
        plugins: [budgetPlugin, evalOAuthPlugin],
      });
      fixture.model.reply(searchBudget, searchAndList, searchAndList, "Done.");

      const threadId = await fixture.webMessage({ text: ASK });
      await fixture.drain();
      await fixture.webMessage({ text: "Also the issues.", threadId });
      await fixture.drain();

      const cards = await webCards(fixture, threadId);
      expect(cards.map(({ label }) => label).sort()).toEqual([
        "Connect your Eval Auth account",
        "Connect your Eval OAuth account",
      ]);
      const mcpCard = cards.find(({ label }) => label.includes("Eval Auth"))!;
      const pluginCard = cards.find(({ label }) => label.includes("OAuth"))!;

      await fixture.advanceTime(601);
      expect(await webCards(fixture, threadId)).toEqual([mcpCard]);

      await fixture.approve(mcpCard.authorizationUrl);
      await fixture.drain();

      const [nextPluginCard] = await webCards(fixture, threadId);
      expect(nextPluginCard).toEqual({
        ...pluginCard,
        authorizationUrl: expect.not.stringMatching(
          pluginCard.authorizationUrl,
        ),
      });
      expect(await fixture.turns(threadId)).toEqual([
        {
          state: "waiting",
          waitReasons: [expect.stringMatching(/^auth:plugin:eval-oauth:/)],
        },
      ]);

      await fixture.approve(nextPluginCard!.authorizationUrl);
      await fixture.drain();

      expect(await webCards(fixture, threadId)).toEqual([]);
      expect(await eventsOf(fixture, "turn_completed", threadId)).toHaveLength(
        1,
      );
    });
  });
});
