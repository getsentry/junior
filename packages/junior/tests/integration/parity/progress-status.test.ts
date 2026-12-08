// The Slack status that `reportProgress` sets, on each engine: it shows
// while the Turn works, stays across later tool calls, and is cleared when
// the Turn waits for a sign-in.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000500";
const PROGRESS = "Checking the deploy";
const DONE = "The deploy finished.";

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

// Main's status waits 1.2 s before it swaps in a new progress status, so
// the reported progress shows only while a call runs that long.
const slowPlugin = defineJuniorPlugin({
  manifest: { name: "slow", displayName: "Slow", description: "Waits" },
  hooks: {
    tools: () => ({
      wait: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
          readOnlyHint: true,
        },
        outputSchema: pluginToolOutputSchema,
        description: "Wait a moment.",
        inputSchema: z.object({}),
        execute: async () => {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return {};
        },
      }),
    }),
  },
});

// The progress, reported directly, through `executeTool`, or from a script,
// then the slow call. A script's calls run in order, so the wait runs after
// the progress shows.
const progress = (via: "direct" | "executeTool" | "codemode") => ({
  text: "",
  toolCalls:
    via === "codemode"
      ? [
          {
            name: "codemode",
            arguments: {
              code: `await tools.reportProgress({ message: ${JSON.stringify(PROGRESS)} });\nawait tools.slow_wait({});`,
            },
          },
        ]
      : [
          via === "direct"
            ? { name: "reportProgress", arguments: { message: PROGRESS } }
            : {
                name: "executeTool",
                arguments: {
                  tool_name: "reportProgress",
                  arguments: { message: PROGRESS },
                },
              },
          { name: "slow_wait", arguments: {} },
        ],
});

// An MCP provider that needs the person's sign-in. `searchMcpTools` is
// sequential, so the calls after it in its batch are skipped.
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

/**
 * The statuses of the thread whose Slack ts is `threadTs`, in order: the
 * loading messages that each one shows, or "" for a clear.
 */
const threadStatuses = (threadTs: string) =>
  slackApiOutbox
    .calls("assistant.threads.setStatus")
    .filter((status) => status.params["thread_ts"] === threadTs)
    .map(({ params }) =>
      params["status"] === "" ? "" : String(params["loading_messages"]),
    );

describe.each(ENGINES)(
  "Progress status on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:report-progress-status", () => {
      it.each(["direct", "executeTool", "codemode"] as const)(
        "shows the progress that reportProgress reports (%s)",
        async (via) => {
          const fixture = await createEngineFixture({
            engine,
            plugins: [slowPlugin],
          });
          const statuses = () => threadStatuses(fixture.slackTs(THREAD_TS));
          fixture.model.reply(progress(via), DONE);

          await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
          await fixture.drain();

          expect(statuses()).toContain(PROGRESS);
          expect(statuses().at(-1)).toBe("");
          expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE]);
        },
      );

      it.each(["direct", "executeTool", "codemode"] as const)(
        "keeps the progress while later tool calls run (%s)",
        async (via) => {
          const fixture = await createEngineFixture({
            engine,
            plugins: [slowPlugin],
          });
          const statuses = () => threadStatuses(fixture.slackTs(THREAD_TS));
          fixture.model.reply(progress(via), call("systemTime", {}), DONE);

          await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
          await fixture.drain();

          const after = statuses().slice(statuses().indexOf(PROGRESS));
          expect(new Set(after)).toEqual(new Set([PROGRESS, ""]));
          expect(after.at(-1)).toBe("");
        },
      );
    });

    describe("delivery:slack-assistant-status", () => {
      it("clears the status when the Turn waits for a sign-in", async () => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        const fixture = await createEngineFixture({
          engine,
          plugins: [budgetPlugin, slowPlugin],
        });
        const statuses = () => threadStatuses(fixture.slackTs(THREAD_TS));
        fixture.model.reply(progress("direct"), {
          text: "",
          toolCalls: [
            {
              name: "searchMcpTools",
              arguments: {
                provider: EVAL_MCP_AUTH_PROVIDER,
                intent: "look up the budget",
              },
            },
            {
              name: "executeTool",
              arguments: {
                tool_name: "reportProgress",
                arguments: { message: "Reading the budget" },
              },
            },
          ],
        });

        await fixture.mention({
          text: "Look up the Q3 budget.",
          ts: THREAD_TS,
        });
        await fixture.drain();

        expect(statuses()).toContain(PROGRESS);
        expect(statuses()).not.toContain("Reading the budget");
        expect(statuses().at(-1)).toBe("");
      });
    });
  },
);
