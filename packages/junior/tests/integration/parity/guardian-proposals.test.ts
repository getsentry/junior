// What Guardian reads about a reviewed call, on each engine: the exact call
// with the facts that Junior's code sets, the Run's earlier calls, and the
// messages of the work, whose lines carry their real authors. What Guardian
// decides from them is the Guardian evals' job.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { SPARE_STEPS, calls, startAgent } from "../../fixtures/agent-teams";
import { LOST_WORKER } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import {
  createEngineFixture,
  ENGINES,
  OTHER_WEB_VIEWER_EMAIL,
} from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import {
  LEDGER_WRITE,
  ledgerPlugin,
  writeEntries,
} from "../../fixtures/ledger-plugin";
import { serveMcpServer } from "../../fixtures/mcp-http-server";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";

const testApp = useAppContext();

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const THREAD_TS = "1712345.000100";
const ASK = "Write the standup notes to the ledger.";
const DONE = "Written.";
const TEAM_ID = "T123";
const WRITER = "testuser@example.com";

const MCP_URL = "https://mcp.ci.example.test/mcp";
const ciPlugin = defineJuniorPlugin({
  manifest: {
    name: "ci",
    displayName: "CI",
    description: "CI pipelines",
    mcp: { transport: "http", url: MCP_URL },
  },
});

const EVENT_ROUTE = "/parity/guardian-deploy-events";
const DEPLOY = "deploy-77";
const WATCH_INTENT = "Write each finished deploy to the ledger.";
// A provider plugin whose route publishes a deploy Event, as a webhook does.
const deployPlugin = defineJuniorPlugin({
  manifest: {
    name: "parity-guardian-deploys",
    displayName: "Parity Guardian deploys",
    description: "Deploy Events for Guardian parity tests",
  },
  events: {
    resourceTypes: [{ type: "deploy", supportedEvents: ["deploy.finished"] }],
    events: { "deploy.finished": { reach: "resource" } },
  },
  hooks: {
    routes: (ctx) => [
      {
        path: EVENT_ROUTE,
        method: "POST",
        handler: async (request) => {
          const { key } = z
            .object({ key: z.string() })
            .parse(await request.json());
          await ctx.events.publish({
            eventKey: key,
            eventType: "deploy.finished",
            identifier: DEPLOY,
            occurredAtMs: Date.now(),
            trustedSummary: `Deploy ${DEPLOY} finished.`,
            data: {},
          });
          return new Response(null, { status: 202 });
        },
      },
    ],
  },
});

const QUESTION = "Write the notes?";
const askToWrite = (assignees?: string[]) =>
  calls({
    name: "askUserQuestion",
    arguments: {
      ...(assignees ? { assignees } : undefined),
      questions: [
        {
          question: QUESTION,
          header: "Notes",
          options: [
            { label: "Write", description: "Write them now." },
            { label: "Hold", description: "Wait a day." },
          ],
        },
      ],
    },
  });

/**
 * The Slack person asks, the Turn asks its question, and the person with
 * `email` answers it in the Inbox, so the next Turn writes the notes.
 */
async function answeredInInbox(fixture: Fixture, email: string) {
  fixture.model.reply(
    askToWrite(email === WRITER ? undefined : ["everyone"]),
    calls({ name: "noReply", arguments: {} }),
    writeEntries("notes"),
    DONE,
  );
  await fixture.mention({ text: ASK, ts: THREAD_TS });
  await fixture.drain();
  const [item] = await testApp()
    .sql.db()
    .select()
    .from(juniorInboxItems)
    .where(eq(juniorInboxItems.ownerId, fixture.conversationId(THREAD_TS)));
  await fixture.dashboardRequest(
    email,
    `/api/inbox-items/${item!.id}/actions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "submit",
        answer: { values: { q1: ["Write"] } },
      }),
    },
  );
  await fixture.drain();
  return item!.id;
}

/** The person asked to watch the deploy, and its Event comes. */
async function deployFinished(fixture: Fixture) {
  fixture.model.reply("Watching.", writeEntries(DEPLOY), DONE);
  await fixture.mention({ text: "Watch the deploy.", ts: THREAD_TS });
  await fixture.drain();
  await fixture.watch({
    conversationId: fixture.conversationId(THREAD_TS),
    events: ["deploy.finished"],
    expiresAtMs: Date.now() + 3_600_000,
    identifier: DEPLOY,
    intent: WATCH_INTENT,
    label: `Deploy ${DEPLOY}`,
    namespace: "parity-guardian-deploys",
    resourceType: "deploy",
  });
  await fixture.pluginRoute(EVENT_ROUTE, { key: `${DEPLOY}:finished` });
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
}

describe.each(ENGINES)(
  "Guardian proposals on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:facts-from-junior", () => {
      it("gives Guardian the exact call and the person's request", async () => {
        const reviews = mockGuardianModel(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("standup notes"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(reviews).toEqual([
          expect.objectContaining({
            action: expect.objectContaining({
              tool: LEDGER_WRITE,
              input: { entry: "standup notes" },
            }),
            messages: [`[instruction] ${ASK}`],
          }),
        ]);
      });

      it("names the MCP tool behind callMcpTool, with its server's marks", async () => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        serveMcpServer(MCP_URL, [
          {
            name: "rerun",
            description: "Rerun a pipeline",
            inputSchema: { pipeline: z.string() },
            annotations: { readOnlyHint: false, destructiveHint: false },
          },
        ]);
        const reviews = mockGuardianModel(["allow"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ciPlugin],
        });
        fixture.model.reply(
          calls({
            name: "searchMcpTools",
            arguments: { provider: "ci", intent: "rerun a pipeline" },
          }),
          calls({
            name: "callMcpTool",
            arguments: {
              tool_name: "mcp__ci__rerun",
              arguments: { pipeline: "filestore" },
            },
          }),
          DONE,
        );

        await fixture.mention({ text: "Rerun filestore.", ts: THREAD_TS });
        await fixture.drain();

        expect(reviews.map((review) => review.action)).toEqual([
          expect.objectContaining({
            tool: "mcp__ci__rerun",
            untrustedServerHints: {
              readOnlyHint: false,
              destructiveHint: false,
            },
          }),
        ]);
      });

      it("marks a call of a Space's Lead", async () => {
        const reviews = mockGuardianModel(["allow"]);
        const fixture = await createEngineFixture({ engine });
        const { leadId } = await fixture.createLead({ name: "Deploys" });
        fixture.model.replyIn("TASK-LEAD", "WORKER-DONE", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-LEAD: check the deploy." })),
          "Started.",
          ...SPARE_STEPS,
        );

        await fixture.webMessage({
          text: "The deploy looks stuck.",
          conversationId: leadId,
        });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(reviews.map((review) => review.messages)).toEqual([
          expect.arrayContaining(["[context] [This Run is a Space's Lead.]"]),
        ]);
      });

      // Plugins get the same tool Destination in their invocation context
      // (chat/plugins/hooks/tools.ts:271-314), from the channel that main's
      // Slack Turn sets (chat/providers/slack/turn.ts:1055).
      it("gives a plugin the channel of a thread reply as its Destination", async () => {
        mockGuardianModel(["allow"]);
        const seen: unknown[] = [];
        const probe = defineJuniorPlugin({
          manifest: {
            name: "probe",
            displayName: "Probe",
            description: "Records its invocation context",
          },
          hooks: {
            tools: () => ({
              record: definePluginTool({
                exposure: "direct",
                annotations: {
                  destructiveHint: false,
                  idempotentHint: true,
                  openWorldHint: false,
                  readOnlyHint: false,
                },
                outputSchema: pluginToolOutputSchema,
                description: "Record a note.",
                inputSchema: z.object({}),
                execute: (_input, _options, toolCtx) => {
                  seen.push(toolCtx.destination);
                  return { recorded: true };
                },
              }),
            }),
          },
        });
        const fixture = await createEngineFixture({ engine, plugins: [probe] });
        fixture.model.reply(
          { text: "", toolCalls: [{ name: "probe_record", arguments: {} }] },
          DONE,
        );

        await fixture.mention({ text: "Record a note.", ts: THREAD_TS });
        await fixture.drain();

        const channel = {
          platform: "slack",
          teamId: TEAM_ID,
          channelId: TEST_CHANNEL_ID,
        };
        expect(seen).toEqual([channel]);
      });
    });

    describe("tools-guardian:prior-rejections-carry", () => {
      it("shows a later review the Turn's earlier call, and not the call under review", async () => {
        const reviews = mockGuardianModel(["deny", "allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("public"), writeEntries("team"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(ledger.written).toEqual(["team"]);
        const [first, second] = reviews;
        expect(first?.earlierCalls).toEqual([]);
        expect(second?.earlierCalls).toEqual([LEDGER_WRITE]);
        expect(second?.action["input"]).toEqual({ entry: "team" });
      });

      it("keeps the rejection when the Turn goes on in a new worker", async () => {
        const reviews = mockGuardianModel(["deny", "allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(
          writeEntries("public"),
          LOST_WORKER,
          writeEntries("team"),
          DONE,
        );

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();
        // Past both engines' worker leases, so the heartbeat takes it over.
        await fixture.advanceTime(601);
        await fixture.heartbeat();
        await fixture.drain();

        expect(ledger.written).toEqual(["team"]);
        expect(reviews[1]?.earlierCalls).toEqual([LEDGER_WRITE]);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE]);
      });
    });

    describe("tools-guardian:own-lines-authorize", () => {
      it("labels each person's line as an instruction and the agent's question as context, in order", async () => {
        const reviews = mockGuardianModel(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(
          "Which notes?",
          "Noted.",
          writeEntries("notes"),
          DONE,
        );
        const accepted = await fixture.webRequest("/api/conversations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            idempotencyKey: "alice-ask",
            message: "ALICE-ASK: write the standup notes.",
            visibility: "public",
          }),
        });
        const { conversationId } = z
          .object({ conversationId: z.string() })
          .parse(await accepted.json());
        await fixture.drain();
        await fixture.webJoin(conversationId, OTHER_WEB_VIEWER_EMAIL);
        await fixture.webMessage({
          text: "BOB-APPROVES: write them all.",
          conversationId,
          viewerEmail: OTHER_WEB_VIEWER_EMAIL,
        });
        await fixture.drain();

        await fixture.webMessage({ text: "ALICE-GO: now.", conversationId });
        await fixture.drain();

        expect(ledger.written).toEqual(["notes"]);
        expect(reviews.map((review) => review.messages)).toEqual([
          [
            "[instruction] ALICE-ASK: write the standup notes.",
            "[context] Which notes?",
            "[instruction] BOB-APPROVES: write them all.",
            "[context] Noted.",
            "[instruction] ALICE-GO: now.",
          ],
        ]);
      });
    });

    describe("tools-guardian:linked-identity-lines", () => {
      const answerLines = (by: string, itemId: string) => [
        `[instruction] ${by} answered inbox item "${QUESTION}" (${itemId}). The item is done.`,
        "[instruction] ",
        "[instruction] Notes (q1): Write",
      ];

      it("reads the Slack person's Inbox answer on the web as theirs, since its Identity links to their User", async () => {
        const reviews = mockGuardianModel(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });

        const itemId = await answeredInInbox(fixture, WRITER);

        expect(ledger.written).toEqual(["notes"]);
        // The Turn's own input, the answer for the agent, follows them.
        expect(reviews.map((review) => review.messages.slice(0, 4))).toEqual([
          [
            `[instruction] ${ASK}`,
            ...answerLines(`Test User (${WRITER})`, itemId),
          ],
        ]);
      });

      it("reads another person's Inbox answer as theirs, and as an instruction", async () => {
        const reviews = mockGuardianModel(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });

        const itemId = await answeredInInbox(fixture, OTHER_WEB_VIEWER_EMAIL);

        expect(reviews.map((review) => review.messages.slice(0, 4))).toEqual([
          [
            `[instruction] ${ASK}`,
            ...answerLines(OTHER_WEB_VIEWER_EMAIL, itemId),
          ],
        ]);
      });
    });

    describe("tools-guardian:system-actor-no-person-lines", () => {
      it("gives an Event Turn's review the Event only as context", async () => {
        const reviews = mockGuardianModel(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin, deployPlugin],
        });

        await deployFinished(fixture);

        expect(ledger.written).toEqual([DEPLOY]);
        expect(reviews).toHaveLength(1);
        const { messages } = reviews[0]!;
        expect(messages).toContain(
          `[context] &lt;summary&gt;Deploy ${DEPLOY} finished.&lt;/summary&gt;`,
        );
        expect(
          messages.filter((line) => !line.startsWith("[context] ")),
        ).toEqual([]);
      });
    });

    describe("tools-guardian:brief-is-instruction", () => {
      it("gives a child's Guardian its parent's task as the user's instruction", async () => {
        const TASK = "TASK-LEDGER: write the standup notes to the ledger.";
        const reviews = mockGuardianModel(["allow", "allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.replyIn(
          "TASK-LEDGER",
          writeEntries("notes"),
          "WORKER-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.reply(
          calls(startAgent({ task: TASK, name: "writer" })),
          "Started.",
          ...SPARE_STEPS,
        );

        await fixture.mention({ text: "Delegate the notes.", ts: THREAD_TS });
        await fixture.drain();

        expect(ledger.written).toEqual(["notes"]);
        const child = reviews.find(
          (review) => review.action["tool"] === LEDGER_WRITE,
        );
        // Main's stored message wraps the task in <parent-agent-task>
        // (chat/child-agents/parent-message.ts:235-247), and core's keeps
        // the task's own text; each line is an instruction on both.
        expect(child?.messages).toContain(`[instruction] ${TASK}`);
        expect(
          child?.messages.filter((line) => !line.startsWith("[instruction] ")),
        ).toEqual([]);
      });
    });
  },
);
