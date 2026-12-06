// What Guardian reads about a reviewed call, on each engine: the facts that
// Junior's code sets, the Turn's earlier rejections, and the root user
// instructions, whose lines carry their real authors. What Guardian decides
// from them is the Guardian evals' job.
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
import {
  DENIED_REASON,
  mockGuardianReviews,
} from "../../fixtures/guardian-model";
import {
  LEDGER_WRITE,
  ledgerPlugin,
  writeEntries,
} from "../../fixtures/ledger-plugin";
import { serveMcpServer } from "../../fixtures/mcp-http-server";
import {
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";

const testApp = useAppContext();

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const THREAD_TS = "1712345.000100";
const ASK = "Write the standup notes to the ledger.";
const DONE = "Written.";
const TEAM_ID = "T123";
const WRITER = "testuser@example.com";

const LEDGER_TOOL = {
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  catalogSource: { id: "ledger", description: "Ledger test tools" },
  description: "Write an entry to the team ledger.",
  identity: { id: "ledger.write", name: "write", plugin: "ledger" },
  name: LEDGER_WRITE,
};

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

const evidenceOf = (proposal: Record<string, unknown>) =>
  z
    .object({
      entries: z.array(z.object({ role: z.string(), text: z.string() })),
    })
    .parse(proposal["evidence"]).entries;

describe.each(ENGINES)(
  "Guardian proposals on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:facts-from-junior", () => {
      it("gives Guardian the Actor, credential, Source and tool that Junior's code knows", async () => {
        const reviews = mockGuardianReviews(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("standup notes"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        const threadTs = fixture.slackTs(THREAD_TS);
        expect(reviews).toHaveLength(1);
        expect(reviews[0]!.proposal).toMatchObject({
          context: {
            actor: { platform: "slack", teamId: TEAM_ID, userId: TEST_USER_ID },
            conversationId: fixture.conversationId(THREAD_TS),
            credential: { actor: { type: "user", userId: TEST_USER_ID } },
            source: {
              kind: "slack",
              visibility: "public",
              teamId: TEAM_ID,
              channelId: TEST_CHANNEL_ID,
              messageTs: threadTs,
              threadTs,
            },
            userIntent: ASK,
          },
          input: { entry: "standup notes" },
          tool: LEDGER_TOOL,
        });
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
        const reviews = mockGuardianReviews(["allow"]);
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

        expect(reviews.map((review) => review.proposal["tool"])).toEqual([
          {
            annotations: { readOnlyHint: false, destructiveHint: false },
            catalogSource: { id: "ci", description: "MCP provider ci" },
            description: "[ci] Rerun a pipeline",
            dispatcherName: "callMcpTool",
            name: "mcp__ci__rerun",
          },
        ]);
      });

      it("marks a call of a Space's Lead", async () => {
        const reviews = mockGuardianReviews(["allow"]);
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

        expect(reviews.map((review) => review.proposal["context"])).toEqual([
          expect.objectContaining({ conversationId: leadId, lead: true }),
        ]);
      });

      // Guardian gets the tool Destination: the channel, with no thread
      // (chat/agent/types.ts:530-541).
      it("gives Guardian the channel of a thread reply as its Destination", async () => {
        const reviews = mockGuardianReviews(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("standup notes"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(
          reviews.map(
            (review) =>
              (review.proposal["context"] as Record<string, unknown>)[
                "destination"
              ],
          ),
        ).toEqual([
          { platform: "slack", teamId: TEAM_ID, channelId: TEST_CHANNEL_ID },
        ]);
      });

      // Plugins get the same tool Destination in their invocation context
      // (chat/plugins/hooks/tools.ts:271-314), from the channel that main's
      // Slack Turn sets (chat/providers/slack/turn.ts:1055).
      it("gives a plugin the channel of a thread reply as its Destination", async () => {
        mockGuardianReviews(["allow"]);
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
      const rejected = [
        {
          decision: "deny",
          input: { entry: "public" },
          reason: DENIED_REASON,
          tool: LEDGER_TOOL,
        },
      ];

      it("shows a later review the Turn's earlier rejection, and not the call under review", async () => {
        const reviews = mockGuardianReviews(["deny", "allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("public"), writeEntries("team"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(ledger.written).toEqual(["team"]);
        const [first, second] = reviews.map((review) => review.proposal);
        expect(first?.["priorRejectedActions"]).toBeUndefined();
        expect(second?.["priorRejectedActions"]).toEqual(rejected);
        const evidence = evidenceOf(second!).map((entry) => entry.role);
        expect(evidence.slice(-2)).toEqual([
          `tool ${LEDGER_WRITE} call`,
          `tool ${LEDGER_WRITE} result`,
        ]);
        expect(JSON.stringify(evidenceOf(second!))).not.toContain("team");
        expect(JSON.stringify(evidenceOf(first!))).not.toContain(
          `tool ${LEDGER_WRITE}`,
        );
      });

      it("keeps the rejection when the Turn goes on in a new worker", async () => {
        const reviews = mockGuardianReviews(["deny", "allow"]);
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
        expect(reviews[1]?.proposal["priorRejectedActions"]).toEqual(rejected);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE]);
      });
    });

    describe("tools-guardian:own-lines-authorize", () => {
      it("labels the requester's earlier lines as the user's and another person's as context, in order", async () => {
        const reviews = mockGuardianReviews(["allow"]);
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
        expect(reviews.map((review) => review.rootLines)).toEqual([
          [
            "user: ALICE-ASK: write the standup notes.",
            "assistant: Which notes?",
            "other person: BOB-APPROVES: write them all.",
            "assistant: Noted.",
            "user: ALICE-GO: now.",
          ],
        ]);
      });
    });

    describe("tools-guardian:linked-identity-lines", () => {
      const answerLines = (by: string, itemId: string) => [
        `user: ${by} answered inbox item "${QUESTION}" (${itemId}). The item is done.`,
        "user: ",
        "user: Notes (q1): Write",
      ];

      it("reads the Slack person's Inbox answer on the web as theirs, since its Identity links to their User", async () => {
        const reviews = mockGuardianReviews(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });

        const itemId = await answeredInInbox(fixture, WRITER);

        expect(ledger.written).toEqual(["notes"]);
        expect(reviews.map((review) => review.rootLines)).toEqual([
          [`user: ${ASK}`, ...answerLines(`Test User (${WRITER})`, itemId)],
        ]);
      });

      it("reads another person's Inbox answer as theirs, and the Slack person's line as another person's", async () => {
        const reviews = mockGuardianReviews(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });

        const itemId = await answeredInInbox(fixture, OTHER_WEB_VIEWER_EMAIL);

        expect(reviews.map((review) => review.rootLines)).toEqual([
          [
            `other person: ${ASK}`,
            ...answerLines(OTHER_WEB_VIEWER_EMAIL, itemId),
          ],
        ]);
      });
    });

    describe("tools-guardian:system-actor-no-person-lines", () => {
      it("gives an Event Turn's review the system Actor and no root lines", async () => {
        const reviews = mockGuardianReviews(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin, deployPlugin],
        });

        await deployFinished(fixture);

        expect(ledger.written).toEqual([DEPLOY]);
        expect(reviews).toHaveLength(1);
        const [{ proposal, rootLines }] = reviews as [(typeof reviews)[number]];
        expect(rootLines).toBeUndefined();
        expect(proposal["context"]).toMatchObject({
          actor: { platform: "system", name: "event" },
          credential: { actor: { platform: "system", name: "event" } },
          source: { kind: "event", eventType: "deploy.finished" },
          userIntent: expect.stringContaining(WATCH_INTENT),
        });
        // The Event's text reaches Guardian only as unlabeled evidence.
        expect(evidenceOf(proposal).at(-1)).toEqual({
          role: "user",
          text: expect.stringContaining(`Deploy ${DEPLOY} finished.`),
        });
      });

      // The evidence is the whole agent history, earlier Turns included
      // (chat/agent/tools.ts:597).
      it("keeps the person's earlier lines in an Event Turn's evidence", async () => {
        const reviews = mockGuardianReviews(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin, deployPlugin],
        });

        await deployFinished(fixture);

        expect(evidenceOf(reviews[0]!.proposal)).toContainEqual({
          role: "user",
          text: "Watch the deploy.",
        });
      });
    });

    describe("tools-guardian:brief-is-instruction", () => {
      it("gives a child's Guardian its parent's task as the user's instruction", async () => {
        const TASK = "TASK-LEDGER: write the standup notes to the ledger.";
        const reviews = mockGuardianReviews(["allow", "allow"]);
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
          (review) =>
            (review.proposal["tool"] as { name: string }).name === LEDGER_WRITE,
        );
        expect(child?.proposal["context"]).toMatchObject({
          source: { kind: "parent_message" },
          userIntent: TASK,
        });
        // Main's stored message wraps the task in <parent-agent-task>
        // (chat/child-agents/parent-message.ts:235-247), and core's keeps
        // the task's own text; each line is the user's on both.
        expect(child?.rootLines).toContain(`user: ${TASK}`);
        expect(
          child?.rootLines?.filter((line) => !line.startsWith("user: ")),
        ).toEqual([]);
      });
    });
  },
);
