import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { delay, http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { mockGuardianModel } from "../fixtures/guardian-model";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../fixtures/service-account-mcp";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import {
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
  TEST_BOT_USER_ID,
} from "../fixtures/slack/factories/ids";
import { usersInfoOk } from "../fixtures/slack/factories/api";
import { disconnectOnAppHome } from "../fixtures/slack-app-home";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  failEvalMcpCodeExchange,
  issueNoEvalMcpRefreshTokens,
  requireEvalMcpWriteScope,
  revokeEvalMcpGrant,
  useEvalMcpClientMetadataDocument,
} from "../msw/handlers/eval-mcp-auth";
import { MCP_AUTH_SESSION_TTL_MS } from "@/chat/mcp/auth-store";
import { mswServer } from "../msw/server";
import { queueSlackApiError } from "../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const WORKER_LEASE_GONE_SECONDS = 601;
const DONE = "All set.";
const ASK = "Look up the Q3 budget & <draft>.";
const ESCAPED_ASK = "Look up the Q3 budget &amp; &lt;draft&gt;.";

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

const docsPlugin = defineJuniorPlugin({
  manifest: {
    name: "docs-mcp",
    displayName: "Docs",
    description: "Docs",
    mcp: {
      transport: "http",
      url: SERVICE_ACCOUNT_MCP_URL,
      allowedTools: ["search"],
    },
    accounts: { userOAuth: false, serviceAccount: { tools: ["search"] } },
  },
});

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const searchBudget = call("searchTools", {
  source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
  intent: "look up the budget",
});
const callBudget = call("executeTool", {
  tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
  arguments: { query: "Q3" },
});

function toolResults(prompt: AgentPrompt): string[] {
  const message = [...prompt.messages]
    .reverse()
    .find(
      (candidate) =>
        typeof candidate.content !== "string" &&
        candidate.content.some((block) => block["type"] === "tool_result"),
    );
  if (!message || typeof message.content === "string") return [];
  return message.content.flatMap((block) =>
    block["type"] === "tool_result" ? [JSON.stringify(block["content"])] : [],
  );
}

function promptText(prompt: AgentPrompt): string {
  return [prompt.system, ...messageTexts(prompt)].join("\n");
}

function count(prompt: AgentPrompt, text: string): number {
  return messageTexts(prompt).join("\n").split(text).length - 1;
}

async function budgetFixture(plugins = [budgetPlugin]) {
  const fixture = await createEngineFixture({ plugins });
  const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);
  const approveLatest = async () => {
    await fixture.approve(links().at(-1)!);
    await fixture.drain();
  };
  return { fixture, links, approveLatest };
}

const OTHER_USER_ID = "U0OTHER";
const OTHER_TS = "1712345.000900";

function useOtherSlackUser() {
  mswServer.use(
    http.post("https://slack.com/api/users.info", async ({ request }) => {
      const user = new URLSearchParams(await request.text()).get("user")!;
      return HttpResponse.json(
        user === OTHER_USER_ID
          ? usersInfoOk({
              userId: user,
              userName: "other",
              realName: "Other Person",
              email: "other@example.com",
            })
          : usersInfoOk({ userId: user }),
      );
    }),
  );
}

async function eventsOf(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  type: string,
) {
  return (await fixture.events(fixture.threadId(THREAD_TS))).filter(
    (event) => event.type === type,
  );
}

describe("MCP sign-in", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:mcp-auth-pause", () => {
    it("parks the Turn for a sign-in that a provider search needs, and resumes it after the person approves", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      const reviews = mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(fixture.model.agentPrompts()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);
      const threadId = fixture.threadId(THREAD_TS);
      expect(await fixture.unindexedEvents(threadId)).not.toEqual([]);
      await fixture.heartbeat();
      await fixture.drain();
      expect(await fixture.unindexedEvents(threadId)).toEqual([]);

      await approveLatest();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(4);
      expect(count(prompts[1]!, "<runtime-turn-context>")).toBe(1);
      expect(count(prompts[1]!, ESCAPED_ASK)).toBe(1);
      expect(JSON.stringify(prompts[3]!.messages.at(-1))).toContain("$150,000");
      expect(reviews).toEqual([
        expect.objectContaining({
          action: expect.objectContaining({
            input: callBudget.toolCalls[0]!.arguments,
          }),
        }),
      ]);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      expect(await eventsOf(fixture, "turn_started")).toHaveLength(1);
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(1);
    });

    it("parks the Turn for a sign-in that an MCP call needs with no search, and resumes it after the person approves", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow", "allow"]);
      fixture.model.reply(callBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(fixture.model.agentPrompts()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);

      await approveLatest();

      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages.at(-1)),
      ).toContain("$150,000");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(1);
    });

    it("parks the Turn again when the provider rejects its grant during a call", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow", "allow"]);
      let revoked = false;
      mswServer.use(
        http.post(EVAL_MCP_SERVER_URL, async ({ request }) => {
          const message = (await request.clone().json()) as {
            method?: string;
          };
          if (message.method === "tools/call" && !revoked) {
            revoked = true;
            revokeEvalMcpGrant();
          }
          return undefined;
        }),
      );
      fixture.model.reply(
        searchBudget,
        searchBudget,
        callBudget,
        searchBudget,
        callBudget,
        DONE,
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();

      expect(links()).toHaveLength(2);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);

      await approveLatest();

      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages.at(-1)),
      ).toContain("$150,000");
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(1);
    });

    it("gives the sign-in wait only to the call whose provider needs it", async () => {
      useServiceAccountMcpServer();
      mswServer.use(
        http.post(SERVICE_ACCOUNT_MCP_URL, async () => {
          await delay(200);
          return undefined;
        }),
      );
      const { fixture, links, approveLatest } = await budgetFixture([
        budgetPlugin,
        docsPlugin,
      ]);
      await fixture.connectServiceAccount("docs-mcp", SERVICE_ACCOUNT_MCP_CODE);
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            ...searchBudget.toolCalls,
            {
              name: "searchTools",
              arguments: { source: "mcp:docs-mcp", intent: "search docs" },
            },
          ],
        },
        DONE,
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      expect(links()).toHaveLength(1);
      await approveLatest();

      const [, docsResult] = toolResults(fixture.model.agentPrompts()[1]!);
      expect(docsResult).toContain("mcp__docs-mcp__search");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("signs in with Junior's metadata document when the provider cannot register clients", async () => {
      const clientId =
        "https://junior.example.test/api/oauth/client-metadata/mcp/eval-auth";
      useEvalMcpClientMetadataDocument(clientId);
      const { fixture, links } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      expect(links()).toHaveLength(1);
      const opened = await fixture.openLink(links()[0]!);
      const authorization = new URL(opened.providerUrl);
      expect(authorization.searchParams.get("client_id")).toBe(clientId);

      await fixture.finishSignIn(opened);
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);

      const document = await fixture.request(new URL(clientId).pathname);
      expect(await document.json()).toMatchObject({
        client_id: clientId,
        redirect_uris: [authorization.searchParams.get("redirect_uri")],
        token_endpoint_auth_method: "none",
      });
    });
  });

  describe("delivery:slack-processing-reaction-sign-in-pause", () => {
    it("shows no processing reaction while the Turn waits for a sign-in, and adds it again on resume", async () => {
      const { fixture, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackReactionsShown(THREAD_TS)).toEqual([]);
      const added = fixture.slackReactions(THREAD_TS).length;

      await approveLatest();

      expect(fixture.slackReactions(THREAD_TS).slice(added)).toEqual([
        "eyes",
        "white_check_mark",
      ]);
      expect(fixture.slackReactionsShown(THREAD_TS)).toEqual([
        "white_check_mark",
      ]);
    });
  });

  describe("tools-guardian:mcp-auth-stop-ignores-late-authorization", () => {
    describe("turn-lifecycle:stop-ends-sign-in-wait", () => {
      it.each(["the stop button", "the `stop` keyword"])(
        "saves a sign-in that comes after a stop with %s, and runs nothing",
        async (stopWith) => {
          const { fixture, links } = await budgetFixture();
          fixture.model.reply(searchBudget, searchBudget, DONE);
          await fixture.mention({ text: ASK, ts: THREAD_TS });
          await fixture.drain();
          if (stopWith === "the stop button") {
            await fixture.stopButton({
              eventTs: "1712345.000150",
              threadTs: THREAD_TS,
            });
          } else {
            await fixture.mention({
              text: "stop",
              ts: "1712345.000150",
              threadTs: THREAD_TS,
            });
          }
          await fixture.drain();

          const page = await fixture.finishSignIn(
            await fixture.openLink(links()[0]!),
          );
          await fixture.drain();

          expect(await page.text()).toContain("no longer waits");
          expect(fixture.model.agentPrompts()).toHaveLength(1);
          expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);
          await fixture.mention({
            text: "And the Q4 budget?",
            ts: "1712345.000200",
            threadTs: THREAD_TS,
          });
          await fixture.drain();
          expect(links()).toHaveLength(1);
          expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
        },
      );
    });
  });

  describe("tools-guardian:mcp-restore-connected-providers", () => {
    it("runs a later Turn whose restored provider needs a new sign-in, and asks for it only when the model uses the provider", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      fixture.model.reply(
        searchBudget,
        searchBudget,
        DONE,
        searchBudget,
        searchBudget,
        DONE,
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();
      revokeEvalMcpGrant();

      await fixture.mention({
        text: "And the Q4 budget?",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(2);
      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(4);
      expect(promptText(prompts[3]!)).toContain(
        "<provider>eval-auth</provider>\n    <needs-sign-in />",
      );

      await approveLatest();

      expect(fixture.model.agentPrompts()).toHaveLength(6);
      const resumed = promptText(fixture.model.agentPrompts()[4]!);
      const catalogs = resumed.slice(
        resumed.lastIndexOf("<active-mcp-catalogs>"),
      );
      expect(catalogs).toContain(
        "<available-tool-count>1</available-tool-count>",
      );
      expect(catalogs).not.toContain("<needs-sign-in />");
      expect(toolResults(fixture.model.agentPrompts()[5]!).join()).toContain(
        "mcp__eval-auth__budget-echo",
      );
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("runs a message that comes after a sign-in wait expired, with no new link", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      fixture.model.reply(
        searchBudget,
        searchBudget,
        DONE,
        searchBudget,
        "It is noon.",
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();
      revokeEvalMcpGrant();
      await fixture.mention({
        text: "And the Q4 budget?",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      expect(links()).toHaveLength(2);

      await fixture.advanceTime(MCP_AUTH_SESSION_TTL_MS / 1000 + 60);
      await fixture.drain();
      await fixture.mention({
        text: "What time is it?",
        ts: "1712345.000300",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(2);
      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(5);
      expect(count(prompts[4]!, "What time is it?")).toBe(1);
      expect(promptText(prompts[4]!)).toContain("<needs-sign-in />");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("It is noon.");
    });
  });

  describe("delivery:oauth-link-private-delivery", () => {
    const sends = () =>
      [
        ...slackApiOutbox.calls("conversations.open"),
        ...slackApiOutbox.calls("chat.postEphemeral"),
        ...slackApiOutbox.messages(),
      ].map((call) => ({
        method: call.method,
        to: call.params["users"] ?? call.params["channel"],
        inThread: call.params["thread_ts"] !== undefined,
        link: hasSignInLink(String(call.params["text"])),
      }));

    it("shows a channel's link to the requester only, ephemerally", async () => {
      const { fixture } = await budgetFixture();
      fixture.model.reply(searchBudget, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(sends()).toEqual([
        {
          method: "chat.postEphemeral",
          to: TEST_CHANNEL_ID,
          inThread: true,
          link: true,
        },
        {
          method: "chat.postMessage",
          to: TEST_CHANNEL_ID,
          inThread: true,
          link: false,
        },
      ]);
      expect(
        slackApiOutbox.calls("chat.postEphemeral")[0]?.params["user"],
      ).toBe(TEST_USER_ID);
    });

    it("sends a DM's link in that DM", async () => {
      const { fixture } = await budgetFixture();
      fixture.model.reply(searchBudget, DONE);
      await fixture.directMessage({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(sends()).toEqual([
        {
          method: "chat.postMessage",
          to: TEST_DM_CHANNEL_ID,
          inThread: true,
          link: true,
        },
        {
          method: "chat.postMessage",
          to: TEST_DM_CHANNEL_ID,
          inThread: true,
          link: false,
        },
      ]);
    });

    it("sends the link in a new DM when the ephemeral message fails", async () => {
      const { fixture } = await budgetFixture();
      fixture.model.reply(searchBudget, DONE);
      queueSlackApiError("chat.postEphemeral", { error: "channel_not_found" });
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(sends()).toEqual([
        {
          method: "conversations.open",
          to: TEST_USER_ID,
          inThread: false,
          link: false,
        },
        {
          method: "chat.postEphemeral",
          to: TEST_CHANNEL_ID,
          inThread: true,
          link: true,
        },
        {
          method: "chat.postMessage",
          to: TEST_DM_CHANNEL_ID,
          inThread: false,
          link: true,
        },
        {
          method: "chat.postMessage",
          to: TEST_CHANNEL_ID,
          inThread: true,
          link: false,
        },
      ]);
    });
  });

  describe("tools-guardian:auth-disabled-no-prompt", () => {
    it("answers another app's bot with the sign-in refusal, and asks no one to connect", async () => {
      const fixture = await createEngineFixture({
        plugins: [budgetPlugin],
        allowedBotUserIds: ["UBOT"],
        allowedDomains: ["example.com"],
      });
      fixture.model.reply(searchBudget, DONE);
      mswServer.use(
        http.post("https://slack.com/api/users.info", async ({ request }) => {
          const user = new URLSearchParams(await request.text()).get("user")!;
          return HttpResponse.json(
            usersInfoOk({ userId: user, email: "", isBot: true }),
          );
        }),
      );

      await fixture.slackEvent({
        type: "app_mention",
        user: "UBOT",
        bot_id: "BUBOT",
        text: `<@${TEST_BOT_USER_ID}> ${ASK}`,
        channel: TEST_CHANNEL_ID,
        ts: fixture.slackTs(THREAD_TS),
        event_ts: fixture.slackTs(THREAD_TS),
      });
      await fixture.drain();

      expect(slackApiOutbox.calls("chat.postEphemeral")).toEqual([]);
      expect(toolResults(fixture.model.agentPrompts()[1]!).join("")).toContain(
        "Authorization is required for eval-auth, but this turn cannot start an authorization flow.",
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE]);
    });
  });

  describe("tools-guardian:resume-credential-actor-matches", () => {
    it("resumes a Turn after its sign-in with its own person's credentials, also after another person's message", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      useOtherSlackUser();
      mockGuardianModel(["allow"]);
      const OTHER_ANSWER = "It is noon.";
      fixture.model.reply(
        searchBudget,
        OTHER_ANSWER,
        searchBudget,
        callBudget,
        DONE,
      );

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      expect(links()).toHaveLength(1);

      await fixture.slackEvent({
        type: "app_mention",
        user: OTHER_USER_ID,
        text: `<@${TEST_BOT_USER_ID}> What time is it?`,
        channel: TEST_CHANNEL_ID,
        thread_ts: fixture.slackTs(THREAD_TS),
        ts: fixture.slackTs(OTHER_TS),
        event_ts: fixture.slackTs(OTHER_TS),
      });
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(OTHER_ANSWER);

      await approveLatest();

      expect(slackApiOutbox.authorizationLinks(OTHER_USER_ID)).toEqual([]);
      expect(links()).toHaveLength(1);
      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages.at(-1)),
      ).toContain("$150,000");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      expect(await eventsOf(fixture, "turn_started")).toHaveLength(2);
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(2);
    });
  });

  describe("turn-lifecycle:other-person-ends-running-turn", () => {
    it("parks a Turn whose last tool call asks for a sign-in while another person's mention replaces it, and answers both", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      useOtherSlackUser();
      mockGuardianModel(["allow"]);
      const OTHER_ANSWER = "It is noon.";
      const step = heldReply(searchBudget);
      fixture.model.reply(step, OTHER_ANSWER, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await step.requested;
      await fixture.slackEvent({
        type: "app_mention",
        user: OTHER_USER_ID,
        text: `<@${TEST_BOT_USER_ID}> What time is it?`,
        channel: TEST_CHANNEL_ID,
        thread_ts: fixture.slackTs(THREAD_TS),
        ts: fixture.slackTs(OTHER_TS),
        event_ts: fixture.slackTs(OTHER_TS),
      });
      step.release();
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(OTHER_ANSWER);
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(1);

      await approveLatest();

      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      expect(await eventsOf(fixture, "turn_started")).toHaveLength(2);
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(2);
    });
  });

  describe("tools-guardian:sign-in-link-reuse", () => {
    it("sends one private link when one step needs the same sign-in twice", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      const searchTwice = {
        text: "",
        toolCalls: [searchBudget.toolCalls[0]!, searchBudget.toolCalls[0]!],
      };
      fixture.model.reply(searchTwice, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      await approveLatest();
      expect(links()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("reuses the link when a later step needs the sign-in after the person's next message", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "Try the budget again.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(
        fixture
          .slackPosts(THREAD_TS)
          .filter((text) => text.includes("I sent you a private link")),
      ).toHaveLength(1);
      expect(messageTexts(fixture.model.agentPrompts()[1]!).slice(-2)).toEqual([
        expect.stringMatching(/^<runtime-turn-context>/),
        expect.stringMatching(
          /^<current-instruction author_id="U0TEST" author_name="Test User" slack_ts="[\d.]+">\nTry the budget again\.\n<\/current-instruction>$/,
        ),
      ]);
      await approveLatest();
      expect(links()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("sends a new link when the person asks again after another browser opened the old one", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.openLink(links()[0]!);
      await expect(fixture.openLink(links()[0]!)).rejects.toThrow("409");

      await fixture.mention({
        text: "Send me a new link.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(2);
      await approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("sends a new link once the old one is too old to reuse, and expires the old link's callback", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(11 * 60);
      await fixture.mention({
        text: "Try the budget again.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      expect(links()).toHaveLength(2);

      const page = await fixture.finishSignIn(
        await fixture.openLink(links()[0]!),
      );
      await fixture.drain();

      expect(page.status).toBe(400);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);
      await approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("posts the sign-in notice once when a lost worker's step runs again", async () => {
      let fixture!: Awaited<ReturnType<typeof createEngineFixture>>;
      let lost = false;
      const crash = defineJuniorPlugin({
        manifest: {
          name: "crash",
          displayName: "Crash",
          description: "Kills the worker during the first MCP search",
        },
        hooks: {
          beforeToolExecute: async ({ tool }) => {
            if (tool.name !== "searchTools" || lost) return;
            lost = true;
            await fixture.loseWorker();
          },
        },
      });
      const setup = await budgetFixture([budgetPlugin, crash]);
      fixture = setup.fixture;
      fixture.model.reply(searchBudget, searchBudget, searchBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
      await fixture.heartbeat();
      await fixture.drain();

      expect(lost).toBe(true);
      expect(
        fixture
          .slackPosts(THREAD_TS)
          .filter((text) => text.includes("I need access to your Eval Auth")),
      ).toHaveLength(1);
      await setup.approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("posts the sign-in notice when the worker was lost after the link went out and before the notice", async () => {
      let fixture!: Awaited<ReturnType<typeof createEngineFixture>>;
      let slow = false;
      const slowStep = defineJuniorPlugin({
        manifest: {
          name: "slow-step",
          displayName: "Slow step",
          description: "Spends two minutes of the step before the MCP search",
        },
        hooks: {
          beforeToolExecute: async ({ tool }) => {
            if (tool.name !== "searchTools" || slow) return;
            slow = true;
            await fixture.passTimeInStep(120);
          },
        },
      });
      const setup = await budgetFixture([budgetPlugin, slowStep]);
      fixture = setup.fixture;
      const { links, approveLatest } = setup;
      fixture.model.reply(searchBudget, searchBudget, searchBudget, DONE);
      fixture.loseWorkerAfterEvent("authorization_requested");

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      expect(links()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([]);

      await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS - 120);
      await fixture.heartbeat();
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(
        fixture
          .slackPosts(THREAD_TS)
          .filter((text) => text.includes("I need access to your Eval Auth")),
      ).toHaveLength(1);
      await approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });
  });

  describe("tools-guardian:mcp-auth-per-person", () => {
    it("asks another person to sign in when they use a provider that the first person connected", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      useOtherSlackUser();
      fixture.model.reply(searchBudget, searchBudget, DONE, searchBudget);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);

      await fixture.slackEvent({
        type: "app_mention",
        user: OTHER_USER_ID,
        text: `<@${TEST_BOT_USER_ID}> ${ASK}`,
        channel: TEST_CHANNEL_ID,
        ts: fixture.slackTs(OTHER_TS),
        event_ts: fixture.slackTs(OTHER_TS),
      });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(slackApiOutbox.authorizationLinks(OTHER_USER_ID)).toHaveLength(1);
      expect(fixture.model.agentPrompts()).toHaveLength(4);
      expect(fixture.slackPosts(OTHER_TS)).not.toContain(DONE);
    });
  });

  it.each(["invalid_grant", "invalid_client"] as const)(
    "keeps the account's tokens when another sign-in for the account fails with %s, and lets the person sign in again later",
    async (error) => {
      const { fixture, links } = await budgetFixture();
      fixture.model.reply(searchBudget, searchBudget, searchBudget, DONE);
      for (const ts of [THREAD_TS, OTHER_TS]) {
        await fixture.mention({ text: ASK, ts });
        await fixture.drain();
      }
      await fixture.approve(links()[0]!);
      await fixture.drain();

      failEvalMcpCodeExchange(error);
      const failed = await fixture.finishSignIn(
        await fixture.openLink(links()[1]!),
      );
      expect(failed.status).toBe(500);

      fixture.model.reply(searchBudget, DONE);
      await fixture.mention({ text: ASK, ts: "1712345.001700" });
      await fixture.drain();
      expect(links()).toHaveLength(2);
      expect(fixture.slackPosts("1712345.001700").at(-1)).toBe(DONE);

      revokeEvalMcpGrant();
      fixture.model.reply(searchBudget, searchBudget, DONE);
      await fixture.mention({ text: ASK, ts: "1712345.001800" });
      await fixture.drain();
      expect(links()).toHaveLength(3);
      await fixture.approve(links()[2]!);
      await fixture.drain();
      expect(fixture.slackPosts("1712345.001800").at(-1)).toBe(DONE);
    },
  );

  describe("tools-guardian:unlink-reprompts", () => {
    it("asks the person to sign in again after they disconnect the provider on App Home", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(
        searchBudget,
        searchBudget,
        callBudget,
        DONE,
        searchBudget,
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);

      await disconnectOnAppHome(fixture.request, EVAL_MCP_AUTH_PROVIDER);
      await fixture.mention({
        text: "Check the budget again.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(2);
      expect(links()[1]).not.toBe(links()[0]);
      expect(fixture.model.agentPrompts()).toHaveLength(5);
    });

    it("sends a new link when the provider revokes the grant before the Turn resumes", async () => {
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      await fixture.approve(links()[0]!);
      revokeEvalMcpGrant();
      await fixture.drain();

      expect(links()).toHaveLength(2);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);
      await approveLatest();
      expect(links()).toHaveLength(2);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("sends a new link that asks for the scope that the provider needs", async () => {
      requireEvalMcpWriteScope();
      issueNoEvalMcpRefreshTokens();
      const { fixture, links, approveLatest } = await budgetFixture();
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      await approveLatest();

      expect(links()).toHaveLength(2);
      const opened = await fixture.openLink(links()[1]!);
      expect(
        new URL(opened.providerUrl).searchParams.get("scope")?.split(" "),
      ).toContain("mcp:write");
      await fixture.finishSignIn(opened);
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });
  });
});

function hasSignInLink(text: string): boolean {
  return (text.match(/https:\/\/[^\s|>)]+/g) ?? []).some((link) => {
    const url = new URL(link);
    return (
      url.origin === "https://junior.example.test" &&
      url.pathname.startsWith("/_junior/connect/")
    );
  });
}
