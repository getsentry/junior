// An MCP provider that needs the person's sign-in, on each engine: the Turn
// parks with a private link, and the person's approval resumes it. After a
// stop, a late approval only saves the grant. A restored provider that needs
// a new sign-in parks the Turn before its prompt.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { delay, http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../../fixtures/service-account-mcp";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
  TEST_BOT_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { usersInfoOk } from "../../fixtures/slack/factories/api";
import { disconnectOnAppHome } from "../../fixtures/slack-app-home";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  issueNoEvalMcpRefreshTokens,
  requireEvalMcpWriteScope,
  revokeEvalMcpGrant,
  useEvalMcpClientMetadataDocument,
} from "../../msw/handlers/eval-mcp-auth";
import { MCP_AUTH_SESSION_TTL_MS } from "@/chat/mcp/auth-store";
import { mswServer } from "../../msw/server";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";
// Text that the prompt escapes, so a second copy of it would show.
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

// A provider that an Admin's service account connects: no sign-in.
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
const searchBudget = call("searchMcpTools", {
  provider: EVAL_MCP_AUTH_PROVIDER,
  intent: "look up the budget",
});
const callBudget = call("callMcpTool", {
  tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
  arguments: { query: "Q3" },
});

/** The text of each tool result in the prompt's newest tool results. */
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

/** How often `text` is in the prompt's messages. */
function count(prompt: AgentPrompt, text: string): number {
  return messageTexts(prompt).join("\n").split(text).length - 1;
}

async function budgetFixture(engine: Engine, plugins = [budgetPlugin]) {
  const fixture = await createEngineFixture({ engine, plugins });
  const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);
  const approveLatest = async () => {
    await fixture.approve(links().at(-1)!);
    await fixture.drain();
  };
  return { fixture, links, approveLatest };
}

const OTHER_USER_ID = "U0OTHER";
const OTHER_TS = "1712345.000900";

/** Slack knows a second person, OTHER_USER_ID, with their own email. */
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

/** The Turn's events of `type`, such as `turn_completed`. */
async function eventsOf(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  type: string,
) {
  return (await fixture.events(fixture.conversationId(THREAD_TS))).filter(
    (event) => event.type === type,
  );
}

describe.each(ENGINES)("MCP sign-in on %s", { timeout: 60_000 }, (engine) => {
  // The provider sends the person back to the callback on this base URL.
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:mcp-auth-pause", () => {
    it("parks the Turn for a sign-in that searchMcpTools needs, and resumes it after the person approves", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      const reviews = mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(fixture.model.agentPrompts()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);
      // The heartbeat indexes the parked Turn's events.
      const conversationId = fixture.conversationId(THREAD_TS);
      expect(await fixture.unindexedEvents(conversationId)).not.toEqual([]);
      await fixture.heartbeat();
      await fixture.drain();
      expect(await fixture.unindexedEvents(conversationId)).toEqual([]);

      await approveLatest();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(4);
      // The resumed Turn keeps its context and instruction, once each.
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

    it("parks the Turn for a sign-in that callMcpTool needs with no search, and resumes it after the person approves", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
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
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      mockGuardianModel(["allow", "allow"]);
      // The provider revokes the grant when the call arrives.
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
      // The docs search ends after the budget search asked for a sign-in.
      mswServer.use(
        http.post(SERVICE_ACCOUNT_MCP_URL, async () => {
          await delay(200);
          return undefined;
        }),
      );
      const { fixture, links, approveLatest } = await budgetFixture(engine, [
        budgetPlugin,
        docsPlugin,
      ]);
      await fixture.connectServiceAccount("docs-mcp", SERVICE_ACCOUNT_MCP_CODE);
      // searchMcpTools is not sequential, so both calls run together.
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            ...searchBudget.toolCalls,
            {
              name: "searchMcpTools",
              arguments: { provider: "docs-mcp", intent: "search docs" },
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
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      expect(links()).toHaveLength(1);
      const authorization = new URL(links()[0]!);
      expect(authorization.searchParams.get("client_id")).toBe(clientId);

      await approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);

      // The provider reads the document at the client ID to learn the callback.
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
      const { fixture, approveLatest } = await budgetFixture(engine);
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

    it("completes the processing reaction while a restored provider's sign-in parks a Turn before its prompt", async () => {
      const { fixture, approveLatest } = await budgetFixture(engine);
      fixture.model.reply(searchBudget, searchBudget, DONE, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();
      revokeEvalMcpGrant();
      const followUpTs = "1712345.000200";

      await fixture.mention({
        text: "And the Q4 budget?",
        ts: followUpTs,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(fixture.slackReactionsShown(followUpTs)).toEqual([
        "white_check_mark",
      ]);
      const added = fixture.slackReactions(followUpTs).length;

      await approveLatest();

      expect(fixture.slackReactions(followUpTs).slice(added)).toEqual([
        "eyes",
        "white_check_mark",
      ]);
      expect(fixture.slackReactionsShown(followUpTs)).toEqual([
        "white_check_mark",
      ]);
    });
  });

  describe("tools-guardian:mcp-auth-stop-ignores-late-authorization", () => {
    describe("turn-lifecycle:stop-ends-sign-in-wait", () => {
      it("saves a sign-in that comes after a stop, and runs nothing", async () => {
        const { fixture, links } = await budgetFixture(engine);
        fixture.model.reply(searchBudget, searchBudget, DONE);
        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();
        await fixture.stopButton({
          eventTs: "1712345.000150",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const approval = await fetch(links()[0]!, { redirect: "manual" });
        const page = await fixture.request(approval.headers.get("location")!);
        await fixture.drain();

        expect(await page.text()).toContain("no longer waits");
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);
        // The next request uses the saved grant, with no new link.
        await fixture.mention({
          text: "And the Q4 budget?",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        expect(links()).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      });
    });
  });

  describe("tools-guardian:mcp-restore-connected-providers", () => {
    it("parks a later Turn whose restored provider needs a new sign-in, before its prompt", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      fixture.model.reply(searchBudget, searchBudget, DONE, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();
      revokeEvalMcpGrant();

      const followUp = "And the Q4 budget?";
      await fixture.mention({
        text: followUp,
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      // The model gets no request until the person signs in again.
      expect(links()).toHaveLength(2);
      expect(fixture.model.agentPrompts()).toHaveLength(3);

      await approveLatest();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(4);
      expect(count(prompts[3]!, followUp)).toBe(1);
      // The first Turn's context is in the history; this one adds none.
      expect(count(prompts[3]!, "<context>")).toBe(1);
      // As main, the Turn that the sign-in resumes does not list the
      // provider until a call connects it again.
      expect(
        [prompts[3]!.system, ...messageTexts(prompts[3]!)].some((text) =>
          text.includes("<provider>eval-auth</provider>"),
        ),
      ).toBe(false);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    // Main checks restored providers only when a run starts, so only core
    // waits here. The steering message must still read as steered after
    // the wait clears, as main reads it at the next step.
    it.runIf(engine === "core")(
      "keeps a steering message steered when the Turn it joined waits for a restored provider's sign-in first",
      async () => {
        const { fixture, approveLatest } = await budgetFixture(engine);
        const step = heldReply(call("systemTime", {}));
        fixture.model.reply(searchBudget, searchBudget, DONE, step, DONE);
        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();
        await approveLatest();

        await fixture.mention({
          text: "check the deploy",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await step.requested;
        revokeEvalMcpGrant();
        const steer = "actually check the other service";
        await fixture.mention({
          text: steer,
          ts: "1712345.000300",
          threadTs: THREAD_TS,
        });
        step.release();
        await fixture.drain();
        // The step that takes the steering waits for the sign-in first.
        expect(fixture.model.agentPrompts()).toHaveLength(4);

        await approveLatest();

        const prompts = fixture.model.agentPrompts().map(messageTexts);
        expect(prompts).toHaveLength(5);
        const turnContexts = (texts: string[]) =>
          texts.filter((text) => text.includes("<runtime-turn-context>"))
            .length;
        // No Turn context of its own and no author name.
        expect(turnContexts(prompts[4]!)).toBe(turnContexts(prompts[3]!));
        expect(prompts[4]!.at(-1)).toContain(steer);
        expect(prompts[4]!.at(-1)).not.toContain("author_name=");
      },
    );

    // The waiting Turn stopped before its request, so the new input runs as
    // a Turn of its own.
    it("answers a Turn that comes while another waits on its restored provider, with no new link", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      fixture.model.reply(
        searchBudget,
        searchBudget,
        DONE,
        "It is noon.",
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

      // The waiting Turn holds the provider, so this Turn skips it.
      await fixture.mention({
        text: "What time is it?",
        ts: "1712345.000300",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(2);
      expect(fixture.model.agentPrompts()).toHaveLength(4);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("It is noon.");

      await approveLatest();
      expect(fixture.model.agentPrompts()).toHaveLength(5);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    // As main, nothing answers a message that waited for a sign-in whose
    // link expired, and no later model request reads it. The next Turn
    // skips the provider and sends no new link.
    it("answers no message whose sign-in link expired, and keeps it out of later requests", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      fixture.model.reply(searchBudget, searchBudget, DONE, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await approveLatest();
      revokeEvalMcpGrant();
      const followUp = "And the Q4 budget?";
      await fixture.mention({
        text: followUp,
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
      expect(prompts).toHaveLength(4);
      expect(count(prompts.at(-1)!, "What time is it?")).toBe(1);
      expect(count(prompts.at(-1)!, followUp)).toBe(0);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      const messages = (
        await fixture.events(fixture.conversationId(THREAD_TS))
      ).filter((event) => JSON.stringify(event).includes(followUp));
      expect(messages.length).toBeGreaterThan(0);
    });
  });

  describe("delivery:oauth-link-private-delivery", () => {
    // Where each Slack send went, and whether it holds the sign-in link.
    const sends = () =>
      [
        ...slackApiOutbox.calls("conversations.open"),
        ...slackApiOutbox.calls("chat.postEphemeral"),
        ...slackApiOutbox.messages(),
      ].map((call) => ({
        method: call.method,
        to: call.params["users"] ?? call.params["channel"],
        inThread: call.params["thread_ts"] !== undefined,
        link: hasAuthorizeLink(String(call.params["text"])),
      }));

    it("shows a channel's link to the requester only, ephemerally", async () => {
      const { fixture } = await budgetFixture(engine);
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
      const { fixture } = await budgetFixture(engine);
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
      const { fixture } = await budgetFixture(engine);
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
        engine,
        plugins: [budgetPlugin],
        allowedBotUserIds: ["UBOT"],
        allowedDomains: ["example.com"],
      });
      fixture.model.reply(searchBudget, DONE);
      // Bot profiles have no email.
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
      const { fixture, links, approveLatest } = await budgetFixture(engine);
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

      // Another person asks in the thread while the Turn waits.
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

      // The resumed Turn calls the provider with the first person's grant:
      // the other person, who never signed in, gets no link.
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
      const { fixture, links, approveLatest } = await budgetFixture(engine);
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

      // The other person's Turn answers while the first one waits.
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
    it("sends a second private link when one step needs the same sign-in twice", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      mockGuardianModel(["allow"]);
      const searchTwice = {
        text: "",
        toolCalls: [searchBudget.toolCalls[0]!, searchBudget.toolCalls[0]!],
      };
      fixture.model.reply(searchTwice, searchBudget, callBudget, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      // Main reuses only a link that existed when its run started.
      expect(links()).toHaveLength(2);
      await approveLatest();
      expect(links()).toHaveLength(2);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("sends a new link when a later step needs the sign-in after the person's next message", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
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

      // Main's new Turn sends its own link. Core's woken Turn does too,
      // though the first link's attempt is still open.
      expect(links()).toHaveLength(2);
      // As main's new Turn, the message that wakes core's waiting Turn gets
      // its own Turn context and names its author.
      expect(messageTexts(fixture.model.agentPrompts()[1]!).slice(-2)).toEqual([
        expect.stringMatching(/^<runtime-turn-context>/),
        expect.stringMatching(
          /^<current-instruction author_id="U0TEST" author_name="Test User" slack_ts="[\d.]+">\nTry the budget again\.\n<\/current-instruction>$/,
        ),
      ]);
      await approveLatest();
      expect(links()).toHaveLength(2);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });
  });

  describe("tools-guardian:mcp-auth-per-person", () => {
    it("asks another person to sign in when they use a provider that the first person connected", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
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

  describe("tools-guardian:unlink-reprompts", () => {
    it("asks the person to sign in again after they disconnect the provider on App Home", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);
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
      // The restored provider needs the sign-in before the model runs.
      expect(fixture.model.agentPrompts()).toHaveLength(4);
    });

    it("sends a new link when the provider revokes the grant before the Turn resumes", async () => {
      const { fixture, links, approveLatest } = await budgetFixture(engine);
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
      const { fixture, links, approveLatest } = await budgetFixture(engine);
      mockGuardianModel(["allow"]);
      fixture.model.reply(searchBudget, searchBudget, callBudget, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      await approveLatest();

      expect(links()).toHaveLength(2);
      expect(
        new URL(links()[1]!).searchParams.get("scope")?.split(" "),
      ).toContain("mcp:write");
      await approveLatest();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });
  });
});

// Whether `text` links to the eval provider's authorize page.
function hasAuthorizeLink(text: string): boolean {
  return (text.match(/https:\/\/[^\s|>)]+/g) ?? []).some((link) => {
    const url = new URL(link);
    return (
      url.origin === "https://eval-auth.example.test" &&
      url.pathname === "/oauth/authorize"
    );
  });
}
