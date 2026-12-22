import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectSignInRequestResponseSchema } from "@/api/schema";
import { MCP_AUTH_SESSION_TTL_MS } from "@/chat/mcp/auth-store";
import { createEngineFixture } from "../fixtures/engine";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { signInRequestsApi } from "../fixtures/sign-in-requests";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  issueEvalMcpTokensWithoutScope,
  issueNoEvalMcpRefreshTokens,
  requireEvalMcpWriteScope,
} from "../msw/handlers/eval-mcp-auth";

const FIRST_TS = "1712345.000100";
const SECOND_TS = "1712345.000500";
const DONE = "All set.";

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

const callBudget = {
  text: "",
  toolCalls: [
    {
      name: "callMcpTool",
      arguments: {
        tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
        arguments: { query: "Q3" },
      },
    },
  ],
};

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function waitingFixture(threads: string[] = [FIRST_TS]) {
  const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
  mockGuardianModel(threads.flatMap(() => ["allow", "allow"]));
  fixture.model.reply(
    ...threads.map(() => callBudget),
    ...threads.flatMap(() => [callBudget, DONE]),
  );
  for (const ts of threads) {
    await fixture.mention({ text: "Look up the Q3 budget.", ts });
    await fixture.drain();
  }
  await fixture.linkSlackUser();
  return fixture;
}

const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);

const settings = (fixture: Fixture) =>
  signInRequestsApi(async (path, init) => await fixture.webRequest(path, init));

async function signInRequests(fixture: Fixture) {
  return await settings(fixture).list();
}

async function connect(fixture: Fixture, threadTs = FIRST_TS) {
  const [request] = (await signInRequests(fixture)).filter(
    ({ threadId }) => threadId === fixture.threadId(threadTs),
  );
  const { threadId, turnId, kind, provider } = request!;
  const response = await settings(fixture).connect({
    threadId,
    turnId,
    kind,
    provider,
  });
  return connectSignInRequestResponseSchema.parse(await response.json());
}

describe(
  "connecting a waiting MCP sign-in from Settings",
  {
    timeout: 60_000,
  },
  () => {
    beforeEach(() => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
    });

    it("continues the Turn with a new link after the Thread's link expired", async () => {
      const fixture = await waitingFixture();
      await fixture.advanceTime(MCP_AUTH_SESSION_TTL_MS / 1000 + 60);
      await fixture.drain();

      await expect(signInRequests(fixture)).resolves.toEqual([
        expect.objectContaining({
          kind: "mcp",
          provider: EVAL_MCP_AUTH_PROVIDER,
          label: "Eval Auth",
          linkLive: false,
        }),
      ]);
      const connected = await connect(fixture);
      if (connected.status !== "redirect") throw new Error("no link");
      await fixture.approve(connected.authorizationUrl);
      await fixture.drain();

      expect(fixture.slackPosts(FIRST_TS).at(-1)).toBe(DONE);
      await expect(signInRequests(fixture)).resolves.toEqual([]);
    });

    it("makes the Thread's link expire when Settings sends a new one", async () => {
      const fixture = await waitingFixture();
      const threadLink = links().at(-1)!;

      const connected = await connect(fixture);
      if (connected.status !== "redirect") throw new Error("no link");
      const stale = await fixture.finishSignIn(
        await fixture.openLink(threadLink),
      );

      expect(stale.status).toBe(400);
      expect(await stale.text()).toContain("Authorization expired");
      await fixture.approve(connected.authorizationUrl);
      await fixture.drain();
      expect(fixture.slackPosts(FIRST_TS).at(-1)).toBe(DONE);
    });

    it("asks for the scope that the provider needs when the account has too little", async () => {
      requireEvalMcpWriteScope();
      issueNoEvalMcpRefreshTokens();
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      mockGuardianModel(["allow", "allow", "allow"]);
      fixture.model.reply(callBudget, callBudget, callBudget, DONE);
      await fixture.mention({ text: "Look up the Q3 budget.", ts: FIRST_TS });
      await fixture.drain();
      await fixture.linkSlackUser();
      await fixture.approve(links().at(-1)!);
      await fixture.drain();
      expect(links()).toHaveLength(2);

      const connected = await connect(fixture);
      if (connected.status !== "redirect") throw new Error("no link");
      const opened = await fixture.openLink(connected.authorizationUrl);
      expect(
        new URL(opened.providerUrl).searchParams.get("scope")?.split(" "),
      ).toContain("mcp:write");
      await fixture.finishSignIn(opened);
      await fixture.drain();

      expect(fixture.slackPosts(FIRST_TS).at(-1)).toBe(DONE);
      expect(links()).toHaveLength(2);
    });

    it("continues the Turn with no new link when the account's tokens do not name their scope", async () => {
      issueEvalMcpTokensWithoutScope();
      const fixture = await waitingFixture([FIRST_TS, SECOND_TS]);
      await fixture.approve(links().at(0)!);
      await fixture.drain();
      expect(fixture.slackPosts(FIRST_TS).at(-1)).toBe(DONE);
      const sent = links().length;

      await expect(connect(fixture, SECOND_TS)).resolves.toEqual({
        status: "resumed",
      });
      await fixture.drain();

      expect(links()).toHaveLength(sent);
      expect(fixture.slackPosts(SECOND_TS).at(-1)).toBe(DONE);
    });

    it("keeps the account's tokens when the person leaves the new sign-in unfinished", async () => {
      requireEvalMcpWriteScope();
      issueNoEvalMcpRefreshTokens();
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      mockGuardianModel(["allow", "allow", "allow", "allow"]);
      fixture.model.reply(callBudget, callBudget, callBudget, callBudget, DONE);
      for (const ts of [FIRST_TS, SECOND_TS]) {
        await fixture.mention({ text: "Look up the Q3 budget.", ts });
        await fixture.drain();
      }
      await fixture.linkSlackUser();
      await fixture.approve(links().at(0)!);
      await fixture.drain();

      const connected = await connect(fixture);
      expect(connected.status).toBe("redirect");
      requireEvalMcpWriteScope(false);

      await expect(connect(fixture, SECOND_TS)).resolves.toEqual({
        status: "resumed",
      });
      await fixture.drain();
      expect(fixture.slackPosts(SECOND_TS).at(-1)).toBe(DONE);
    });

    it("continues a second Thread with no new link once the person connected in the first", async () => {
      const fixture = await waitingFixture([FIRST_TS, SECOND_TS]);
      await fixture.approve(links().at(0)!);
      await fixture.drain();
      expect(fixture.slackPosts(FIRST_TS).at(-1)).toBe(DONE);
      const sent = links().length;

      await expect(connect(fixture, SECOND_TS)).resolves.toEqual({
        status: "resumed",
      });
      await fixture.drain();

      expect(links()).toHaveLength(sent);
      expect(fixture.slackPosts(SECOND_TS).at(-1)).toBe(DONE);
    });
  },
);
