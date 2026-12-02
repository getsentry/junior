import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { queueSlackRateLimit } from "../../msw/handlers/slack-api";
import {
  createEngineFixture,
  ENGINES,
  slackConversationId,
} from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";

const THREAD_TS = "1712345.000300";

// A plugin whose tool needs the person to sign in.
const oauthPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-oauth",
    displayName: "Eval OAuth",
    description: "Eval OAuth fixture",
    credentials: {
      type: "oauth-bearer",
      domains: ["example.com"],
      authTokenEnv: "EVAL_OAUTH_ACCESS_TOKEN",
    },
    oauth: {
      clientIdEnv: "EVAL_OAUTH_CLIENT_ID",
      clientSecretEnv: "EVAL_OAUTH_CLIENT_SECRET",
      authorizeEndpoint:
        "https://example.com/junior-eval-oauth/oauth/authorize",
      tokenEndpoint: "https://example.com/junior-eval-oauth/oauth/token",
      scope: "read",
    },
  },
  hooks: {
    resolveOAuthAccount: () => ({ id: "eval-account-1" }),
    tools: () => ({
      issues: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
          readOnlyHint: true,
        },
        outputSchema: pluginToolOutputSchema,
        description: "List the issues.",
        inputSchema: z.object({}),
        execute: async (_input, _options, ctx) => {
          const response = await ctx.egress.fetch({
            operation: "list",
            provider: "eval-oauth",
            request: new Request("https://example.com/api/issues"),
          });
          return { status: response.status };
        },
      }),
    }),
  },
});

describe.each(ENGINES)("Delivery on %s", { timeout: 60_000 }, (engine) => {
  describe("delivery:event-turn-reply-to-location", () => {
    it("posts a timer Event's reply in the Conversation's Slack thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("I'll check the deploy in an hour.");
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();

      fixture.model.reply("The deploy finished.");
      await fixture.timerFires({
        conversationId: slackConversationId(THREAD_TS),
        intent: "Check the deploy.",
      });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "I'll check the deploy in an hour.",
        "The deploy finished.",
      ]);
    });
  });

  describe("delivery:slack-reply-retryable-failure-retried", () => {
    it("posts a reply after Slack rate-limits its first try", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");
      queueSlackRateLimit("chat.postMessage", 1);
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      // The rate-limited try, then the post that worked.
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "The deploy finished.",
        "The deploy finished.",
      ]);
    });
  });

  describe("delivery:auth-pause-thread-notice", () => {
    it("tells the thread that the Turn waits for the person's sign-in", async () => {
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
      const fixture = await createEngineFixture({
        engine,
        plugins: [oauthPlugin],
      });
      fixture.model.reply({
        text: "",
        toolCalls: [{ name: "evalOauth_issues", arguments: {} }],
      });
      await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
      await fixture.drain();

      expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        `<@${TEST_USER_ID}> I need access to your Eval OAuth account to continue. I sent you a private link.\n\n*Why:* List my issues.`,
      ]);
    });
  });
});
