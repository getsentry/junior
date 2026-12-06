// What the Sandbox gives out on each engine: a Preview URL that Guardian
// reviews and that the requester may send a personal token to, and auth env
// vars that hold only a placeholder.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { HOST_MANAGED_CREDENTIAL_PLACEHOLDER } from "@/chat/plugins/auth/auth-token-placeholder";
import { previewOriginBelongsTo } from "@/personal-tokens/preview-origins";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { coreGap, createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  DENIED_REASON,
  mockGuardianModel,
} from "../../fixtures/guardian-model";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
} from "../../fixtures/slack/factories/ids";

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
        expect(reviews.map((review) => review["input"])).toEqual([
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

      // Main renews the records of a resumed Sandbox's Previews for the
      // person whose Turn resumed it (src/chat/agent/tools.ts:183-191).
      // Core's prepareSandbox runs only plugin hooks
      // (src/turn-steps/tools.ts:329).
      it(
        "records a Preview for the person whose later Turn reopens its Sandbox",
        coreGap(engine),
        async () => {
          mockGuardianModel(["allow"]);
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
        },
      );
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
  },
);
