// What the Sandbox gives out on each engine: a Preview URL that Guardian
// reviews and that the requester may send a personal token to, auth env
// vars that hold only a placeholder, and a connect prompt when the person
// has no connection.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { HOST_MANAGED_CREDENTIAL_PLACEHOLDER } from "@/chat/plugins/auth/auth-token-placeholder";
import { previewOriginBelongsTo } from "@/personal-tokens/preview-origins";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import {
  DENIED_REASON,
  mockGuardianModel,
} from "../../fixtures/guardian-model";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const NEXT_TS = "1712345.000200";
// The email that the Slack fake gives the test user.
const REQUESTER_EMAIL = "testuser@example.com";
const DEMO_SECRET = "demo-real-secret";

// Another person in the channel, and the email that the Slack fake gives
// them.
const OTHER_USER_ID = "U0OTHER";
const OTHER_EMAIL = "u0other@example.com";

/** Whether the person with `email` may send a personal token to `url`. */
async function recorded(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  email: string,
  url: string,
): Promise<boolean> {
  return await previewOriginBelongsTo(
    { state: fixture.state },
    { email, origin: new URL(url).origin },
  );
}

// A provider whose sandbox commands authenticate with DEMO_AUTH_TOKEN.
const demoPlugin = defineJuniorPlugin({
  manifest: {
    name: "demo",
    displayName: "Demo",
    description: "Sandbox credential fixture",
    credentials: {
      type: "oauth-bearer",
      domains: ["api.demo.example.com"],
      authTokenEnv: "DEMO_AUTH_TOKEN",
    },
  },
});

// The eval OAuth provider, whose API is on a reserved domain that MSW
// answers. Its sandbox commands reach the API through the Sandbox's egress.
const ISSUES_HOST = "issues.eval-oauth.test";
const issuesPlugin = defineJuniorPlugin({
  ...evalOAuthPlugin,
  manifest: {
    ...evalOAuthPlugin.manifest,
    credentials: {
      type: "oauth-bearer",
      domains: [ISSUES_HOST],
      authTokenEnv: "EVAL_OAUTH_ACCESS_TOKEN",
    },
  },
});
const listIssues = () =>
  call("bash", {
    command: `curl -sS --fail-with-body -H "Authorization: Bearer $EVAL_OAUTH_ACCESS_TOKEN" http://${ISSUES_HOST}/api/issues`,
  });

function call(name: string, args: Record<string, unknown>): AgentStep {
  return { text: "", toolCalls: [{ name, arguments: args }] };
}

const createPreview = (port: number) =>
  call("executeTool", { tool_name: "createPreview", arguments: { port } });

/** The tool result that the model read after each tool step, in order. */
function toolResults(prompts: readonly AgentPrompt[]): unknown[] {
  return prompts.flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) => {
      if (block["type"] !== "tool_result") return [];
      const text = String(block["content"]);
      return [block["is_error"] ? { error: text } : JSON.parse(text)];
    });
  });
}

describe.each(ENGINES)(
  "sandbox access on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:create-preview", () => {
      it("gives a reviewed Preview URL, records it for the requester, and refuses a denied one", async () => {
        const reviews = mockGuardianModel(["allow", "deny"]);
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          createPreview(3000),
          "Here it is.",
          createPreview(4000),
          "Not shared.",
        );

        await fixture.mention({ text: "Share the dev server.", ts: THREAD_TS });
        await fixture.drain();
        const [shared] = toolResults(fixture.model.agentPrompts()) as [
          { url: string },
        ];
        expect(shared).toEqual({
          url: expect.stringMatching(/^https:\/\/.+-3000\.preview\.localhost$/),
        });
        expect(await recorded(fixture, REQUESTER_EMAIL, shared.url)).toBe(true);

        await fixture.mention({
          text: "Share the admin server too.",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const [, denied] = toolResults(fixture.model.agentPrompts()) as [
          unknown,
          { error: string },
        ];
        expect(denied.error).toContain(`Reason: ${DENIED_REASON}`);
        expect(reviews.map((review) => review.action["input"])).toEqual([
          { port: 3000 },
          { port: 4000 },
        ]);
        // The denied call made no Preview, so its URL has no record.
        const admin = shared.url.replace("-3000.", "-4000.");
        expect(await recorded(fixture, REQUESTER_EMAIL, admin)).toBe(false);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Here it is.",
          "Not shared.",
        ]);
      });

      // A resumed Sandbox's Previews are recorded for the person whose Turn
      // resumed it (src/chat/agent/tools.ts:183-191).
      it("records a Preview for the person whose later Turn reopens its Sandbox", async () => {
        mockGuardianModel(["allow", "allow"]);
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          createPreview(3000),
          "Here it is.",
          call("bash", { command: "true" }),
          "Checked.",
        );
        await fixture.mention({
          text: "Share the dev server.",
          ts: THREAD_TS,
        });
        await fixture.drain();
        const [shared] = toolResults(fixture.model.agentPrompts()) as [
          { url: string },
        ];

        const reply = {
          user: OTHER_USER_ID,
          text: `<@${TEST_BOT_USER_ID}> check the server`,
          channel: TEST_CHANNEL_ID,
          ts: fixture.slackTs(NEXT_TS),
          event_ts: fixture.slackTs(NEXT_TS),
          thread_ts: fixture.slackTs(THREAD_TS),
        };
        await fixture.slackEvent({ ...reply, type: "app_mention" });
        await fixture.slackEvent({
          ...reply,
          type: "message",
          channel_type: "channel",
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Here it is.",
          "Checked.",
        ]);
        expect(await recorded(fixture, OTHER_EMAIL, shared.url)).toBe(true);
      });
    });

    describe("tools-guardian:env-placeholder", () => {
      it("gives a sandbox command the placeholder in a provider's auth env var, never the real token", async () => {
        // The host holds the real token, and the local Sandbox inherits the
        // host env, so only the placeholder keeps it out.
        vi.stubEnv("DEMO_AUTH_TOKEN", DEMO_SECRET);
        const fixture = await createEngineFixture({
          engine,
          plugins: [demoPlugin],
        });
        fixture.model.reply(
          call("bash", { command: 'printf "%s" "$DEMO_AUTH_TOKEN"' }),
          "Done.",
        );

        await fixture.mention({ text: "Check the token.", ts: THREAD_TS });
        await fixture.drain();

        expect(toolResults(fixture.model.agentPrompts())).toEqual([
          expect.objectContaining({
            exit_code: 0,
            stdout: HOST_MANAGED_CREDENTIAL_PLACEHOLDER,
          }),
        ]);
        expect(JSON.stringify(fixture.model.agentPrompts())).not.toContain(
          DEMO_SECRET,
        );
      });
    });

    describe("tools-guardian:plugin-oauth-pause-from-sandbox", () => {
      it("parks a sandbox command that has no connection, sends the connect link, and resumes after sign-in", async () => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        const fixture = await createEngineFixture({
          engine,
          plugins: [issuesPlugin],
        });
        const sent: string[] = [];
        mswServer.use(
          http.get(`https://${ISSUES_HOST}/api/issues`, ({ request }) => {
            sent.push(request.headers.get("authorization") ?? "");
            return HttpResponse.json([{ title: "Fix login" }]);
          }),
        );
        fixture.model.reply(listIssues(), listIssues(), "Fix login is open.");

        await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
        await fixture.drain();

        // The command's request did not reach the provider, and the Turn
        // waits for the sign-in.
        expect(sent).toEqual([]);
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          expect.stringContaining(
            "I need access to your Eval OAuth account to continue.",
          ),
        ]);

        await fixture.approve(
          slackApiOutbox.authorizationLinks(TEST_USER_ID)[0]!,
        );
        await fixture.drain();

        expect(sent).toHaveLength(1);
        expect(sent[0]).not.toContain(HOST_MANAGED_CREDENTIAL_PLACEHOLDER);
        expect(toolResults(fixture.model.agentPrompts()).at(-1)).toMatchObject({
          exit_code: 0,
          stdout: expect.stringContaining("Fix login"),
        });
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Fix login is open.");
      });
    });
  },
);
