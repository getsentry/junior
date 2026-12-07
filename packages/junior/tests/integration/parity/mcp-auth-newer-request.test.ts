// A new message from the person while a Turn waits for their sign-in, on
// each engine. Main ends the waiting Turn and starts a new one. Core puts
// the message into the waiting Turn and wakes it, as decided for tool-call
// sign-in waits. Each case asserts each engine's side. Another participant's
// dashboard message or an Event ends a dashboard Turn's wait on both.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { conversationPendingMessagesReportSchema } from "@/api/schema/conversation-pending-messages";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  OTHER_WEB_VIEWER_EMAIL,
  type Engine,
} from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const ASK = "Look up the budget.";
const DROP = "Never mind the budget. What is 17 + 25?";
const ANSWER = "It is 42.";
const CONNECTED = "Eval Auth is connected.";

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

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const searchBudget = call("searchMcpTools", {
  provider: EVAL_MCP_AUTH_PROVIDER,
  intent: "look up the budget",
});
const listIssues = call("evalOauth_issues", {});

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

/** How many events of `type` the Conversation has. */
async function countEvents(fixture: Fixture, id: string, type: string) {
  return (await fixture.events(id)).filter((event) => event.type === type)
    .length;
}

/** The sign-in links that the person got, oldest first. */
const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);

/** The dashboard's connect prompt of the Conversation, if any. */
async function readAuthorization(fixture: Fixture, id: string) {
  return conversationPendingMessagesReportSchema.parse(
    await (
      await fixture.webRequest(
        `/api/conversations/${encodeURIComponent(id)}/pending-messages`,
        { method: "GET" },
      )
    ).json(),
  ).authorization;
}

/** A public dashboard Conversation whose Turn waits for a sign-in. */
async function waitingWebConversation(fixture: Fixture) {
  const accepted = await fixture.webRequest("/api/conversations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotencyKey: "sign-in-ask",
      message: `/eval-auth ${ASK}`,
      visibility: "public",
    }),
  });
  const { conversationId } = (await accepted.json()) as {
    conversationId: string;
  };
  await fixture.drain();
  const prompt = await readAuthorization(fixture, conversationId);
  expect(prompt).toBeTruthy();
  return { id: conversationId, link: prompt!.authorizationUrl };
}

describe.each(ENGINES)(
  "a new message during a sign-in wait on %s",
  { timeout: 60_000 },
  (engine: Engine) => {
    beforeEach(() => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
    });

    describe("tools-guardian:mcp-auth-newer-request", () => {
      it("answers a message that drops the request, and runs nothing for it after the sign-in", async () => {
        const fixture = await createEngineFixture({
          engine,
          plugins: [budgetPlugin],
        });
        fixture.model.reply(searchBudget, ANSWER, CONNECTED);
        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();
        await fixture.mention({
          text: DROP,
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        const id = fixture.conversationId(THREAD_TS);

        expect(links()).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(ANSWER);
        // Main starts a Turn for the new message; core wakes the one that
        // waits.
        expect(await countEvents(fixture, id, "turn_started")).toBe(
          engine === "core" ? 1 : 2,
        );

        await fixture.approve(links()[0]!);
        await fixture.drain();

        // Main's waiting Turn resumes and only confirms the connection.
        // Core's Turn ended with its answer, so the sign-in only saves the
        // grant.
        expect(fixture.model.agentPrompts()).toHaveLength(
          engine === "core" ? 2 : 3,
        );
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(
          engine === "core" ? ANSWER : CONNECTED,
        );
      });

      it("answers the newest request with the first link after the person asks again", async () => {
        vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
        vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
        const fixture = await createEngineFixture({
          engine,
          plugins: [evalOAuthPlugin],
        });
        const again = "Forget that. Is an identity connected?";
        fixture.model.reply(listIssues, listIssues, listIssues, "pineapple");
        await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
        await fixture.drain();
        await fixture.mention({
          text: again,
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        const id = fixture.conversationId(THREAD_TS);

        // Main's new Turn asks with a new link; core's woken Turn waits on
        // the link it sent.
        expect(links()).toHaveLength(engine === "core" ? 1 : 2);
        expect(await countEvents(fixture, id, "turn_started")).toBe(
          engine === "core" ? 1 : 2,
        );

        await fixture.approve(links()[0]!);
        await fixture.drain();

        const last = messageTexts(fixture.model.agentPrompts().at(-1)!);
        expect(last.some((text) => text.includes(again))).toBe(true);
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("pineapple");
      });
    });

    describe("turn-lifecycle:other-input-ends-web-sign-in-wait", () => {
      it("ends a dashboard Turn's sign-in wait when another participant writes, and runs nothing after the sign-in", async () => {
        const fixture = await createEngineFixture({
          engine,
          plugins: [budgetPlugin],
        });
        fixture.model.reply(searchBudget, ANSWER, CONNECTED);
        const { id, link } = await waitingWebConversation(fixture);

        await fixture.webJoin(id, OTHER_WEB_VIEWER_EMAIL);
        await fixture.webMessage({
          text: DROP,
          conversationId: id,
          viewerEmail: OTHER_WEB_VIEWER_EMAIL,
        });
        await fixture.drain();

        expect(await readAuthorization(fixture, id)).toBeFalsy();
        expect(await countEvents(fixture, id, "turn_started")).toBe(2);
        await fixture.approve(link);
        await fixture.drain();
        expect(fixture.model.agentPrompts()).toHaveLength(2);
        // The ended Turn and the new one.
        expect(await countEvents(fixture, id, "turn_completed")).toBe(2);
      });

      it("ends a dashboard Turn's sign-in wait when an Event comes, and runs nothing after the sign-in", async () => {
        const fixture = await createEngineFixture({
          engine,
          plugins: [budgetPlugin],
        });
        fixture.model.reply(searchBudget, "Checked.", CONNECTED);
        const { id, link } = await waitingWebConversation(fixture);

        await fixture.timerFires({
          conversationId: id,
          intent: "Check the deploy.",
        });
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(await readAuthorization(fixture, id)).toBeFalsy();
        await fixture.approve(link);
        await fixture.drain();
        expect(fixture.model.agentPrompts()).toHaveLength(2);
        // The ended Turn and the new one.
        expect(await countEvents(fixture, id, "turn_completed")).toBe(2);
      });
    });

    describe("tools-guardian:mcp-pending-provider-not-restored", () => {
      describe("turn-lifecycle:supersede-clears-connect-prompt", () => {
        it("answers a dashboard message that comes while a Turn waits for a sign-in", async () => {
          const fixture = await createEngineFixture({
            engine,
            plugins: [budgetPlugin],
          });
          fixture.model.reply(searchBudget, ANSWER);
          const id = await fixture.webMessage({ text: `/eval-auth ${ASK}` });
          await fixture.drain();
          const readAuthorization = async () =>
            conversationPendingMessagesReportSchema.parse(
              await (
                await fixture.webRequest(
                  `/api/conversations/${encodeURIComponent(id)}/pending-messages`,
                  { method: "GET" },
                )
              ).json(),
            ).authorization;
          expect(await readAuthorization()).toBeTruthy();
          await fixture.webMessage({ text: DROP, conversationId: id });
          await fixture.drain();

          expect(fixture.model.agentPrompts()).toHaveLength(2);
          // Main ends the waiting Turn with no reply and answers in a new
          // one; core answers in the Turn that waited.
          expect(await countEvents(fixture, id, "turn_started")).toBe(
            engine === "core" ? 1 : 2,
          );
          expect(await countEvents(fixture, id, "turn_completed")).toBe(
            engine === "core" ? 1 : 2,
          );
          expect(await readAuthorization()).toBeFalsy();
        });
      });
    });
  },
);
