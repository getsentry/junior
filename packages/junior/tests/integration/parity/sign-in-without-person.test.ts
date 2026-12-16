import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_MANAGED_CREDENTIAL_PLACEHOLDER } from "@/chat/plugins/auth/auth-token-placeholder";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { usersInfoOk } from "../../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
} from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";
import { mswServer } from "../../msw/server";

const ISSUES_HOST = "issues.example.test";
const sandboxIssuesPlugin = defineJuniorPlugin({
  manifest: {
    ...evalOAuthPlugin.manifest,
    credentials: {
      type: "oauth-bearer",
      domains: [ISSUES_HOST],
      authTokenEnv: "EVAL_OAUTH_ACCESS_TOKEN",
    },
  },
});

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
const ANSWER = "No access, so no digest.";
const THREAD_TS = "1712345.000100";
const DISABLED = (provider: string) =>
  `Authorization is required for ${provider}, but this turn cannot start an authorization flow.`;

const PLUGIN_TOOL = {
  via: "a plugin tool",
  plugin: evalOAuthPlugin,
  step: call("evalOauth_issues", {}),
  error: DISABLED("eval-oauth"),
};
const SANDBOX_COMMAND = {
  via: "a sandbox command",
  plugin: sandboxIssuesPlugin,
  step: call("bash", {
    command: `curl -sS --max-time 10 -H "Authorization: Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}" http://${ISSUES_HOST}/api/issues`,
  }),
  error: DISABLED("eval-oauth"),
};
const MCP_PROVIDER = {
  via: "an MCP provider",
  plugin: budgetPlugin,
  step: call("searchMcpTools", {
    provider: EVAL_MCP_AUTH_PROVIDER,
    intent: "look up the budget",
  }),
  error: "MCP provider connect failed",
};

function modelResult(
  engine: (typeof ENGINES)[number],
  { via, error }: { via: string; error: string },
): string {
  if (engine !== "core" || via !== SANDBOX_COMMAND.via) return error;
  const output = JSON.stringify({
    cwd: "/vercel/sandbox",
    exit_code: 0,
    stderr: "",
    stdout:
      "junior-auth-required provider=eval-oauth grant=default access=read 401 unauthorized\nNo eval-oauth credentials available.",
  });
  return `${output}\n${error}`;
}

describe.each(ENGINES)(
  "sign-ins without a person on %s",
  { timeout: 60_000 },
  (engine) => {
    beforeEach(() => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
    });

    describe("tools-guardian:auth-disabled-turn-continues", () => {
      it.each([PLUGIN_TOOL, SANDBOX_COMMAND, MCP_PROVIDER])(
        "gives an Automation run on system credentials main's error from $via, and posts its answer",
        async (path) => {
          const { plugin, step } = path;
          const fixture = await createEngineFixture({
            engine,
            plugins: [plugin],
          });
          fixture.model.reply(step, call("reply", { text: ANSWER }));

          const automationId = await fixture.scheduledRunDue(
            "Post the open issues.",
          );
          await fixture.drain();
          await fixture.heartbeat();
          await fixture.drain();

          expect(toolResults(fixture.model.agentPrompts()[1])).toEqual([
            modelResult(engine, path),
          ]);
          expect(await fixture.automationRuns(automationId)).toEqual([
            {
              status: "completed",
              resultMessageTs: expect.any(String),
              errorMessage: null,
            },
          ]);
          expect(fixture.slackMessages()).toEqual([
            {
              channel: TEST_CHANNEL_ID,
              text: expect.stringMatching(new RegExp(`^${ANSWER}`)),
            },
          ]);
          expect(slackApiOutbox.calls("chat.postEphemeral")).toEqual([]);
        },
      );
    });

    describe("tools-guardian:auth-disabled-bot-plugin-answers", () => {
      it.each([PLUGIN_TOOL, SANDBOX_COMMAND])(
        "gives another app's bot main's error from $via, and posts the answer",
        async (path) => {
          const { plugin, step } = path;
          const fixture = await createEngineFixture({
            engine,
            plugins: [plugin],
            allowedBotUserIds: ["UBOT"],
          });
          fixture.model.reply(step, ANSWER);
          mswServer.use(
            http.post(
              "https://slack.com/api/users.info",
              async ({ request }) => {
                const user = new URLSearchParams(await request.text()).get(
                  "user",
                )!;
                return HttpResponse.json(
                  usersInfoOk({ userId: user, email: "", isBot: true }),
                );
              },
            ),
          );

          await fixture.slackEvent({
            type: "app_mention",
            user: "UBOT",
            bot_id: "BUBOT",
            text: `<@${TEST_BOT_USER_ID}> List the issues.`,
            channel: TEST_CHANNEL_ID,
            ts: fixture.slackTs(THREAD_TS),
            event_ts: fixture.slackTs(THREAD_TS),
          });
          await fixture.drain();

          expect(toolResults(fixture.model.agentPrompts()[1])).toEqual([
            modelResult(engine, path),
          ]);
          expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER]);
          expect(slackApiOutbox.calls("chat.postEphemeral")).toEqual([]);
        },
      );
    });
  },
);
