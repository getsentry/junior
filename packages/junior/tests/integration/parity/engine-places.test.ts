// A Slack channel or a Space sets `turn.engine` to the engine that the
// install does not run. Each input runs on the engine of its Conversation's
// root, read again for each input, and both engines' queues run.
import { eq } from "drizzle-orm";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { spaceSchema } from "@/spaces/schema/space";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { acceptedConversationMessageSchema } from "@/conversations/schema/create";
import { conversationPendingMessagesReportSchema } from "@/conversations/schema/pending-messages";
import { juniorLocationConfigurations } from "@/db/schema";
import { useLogRecords } from "../../fixtures/logging";
import { useAppContext } from "../../fixtures/app-context";
import { heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  mentionIn,
  OTHER_CHANNEL_ID,
  otherEngine,
  setChannelEngine,
  setSpaceEngine,
  turnEngines,
} from "../../fixtures/engine-places";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const testApp = useAppContext();
const records = useLogRecords();

const THREAD_TS = "1712345.010100";
const NEXT_TS = "1712345.010200";
const OTHER_TS = "1712345.010300";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

// An MCP provider whose first use waits for the person's sign-in.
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
const searchBudget = {
  text: "",
  toolCalls: [
    {
      name: "searchMcpTools",
      arguments: { provider: EVAL_MCP_AUTH_PROVIDER, intent: "the budget" },
    },
  ],
};

/** The web viewer creates a Space, and starts a Conversation in it. */
async function startInSpace(fixture: Fixture, message: string) {
  const space = spaceSchema.parse(
    await (
      await fixture.webRequest("/api/spaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Engines" }),
      })
    ).json(),
  );
  const started = await fixture.webRequest("/api/conversations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotencyKey: crypto.randomUUID(),
      message,
      spaceId: space.id,
      uploadIds: [],
    }),
  });
  const { conversationId } = acceptedConversationMessageSchema.parse(
    await started.json(),
  );
  return { conversationId, spaceId: space.id };
}

/** A catalog tool's call, through executeTool. */
const setConfiguration = (value: string | null) => ({
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: {
        tool_name: "setConfiguration",
        arguments: { key: "turn.engine", value },
      },
    },
  ],
});

describe.each(ENGINES)(
  "a %s install with a place on the other engine",
  { timeout: 60_000 },
  (engine) => {
    const other = otherEngine(engine);

    describe("turn-lifecycle:engine-per-place", () => {
      it("runs a mention in a channel set to the other engine there, and a mention in another channel on the install's engine", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        fixture.model.replyIn("MOVED-ASK", "MOVED-DONE");
        fixture.model.replyIn("STAYED-ASK", "STAYED-DONE");

        await fixture.mention({ text: "MOVED-ASK", ts: THREAD_TS });
        await fixture.slackEvent(
          mentionIn(OTHER_CHANNEL_ID, "STAYED-ASK", fixture.slackTs(OTHER_TS)),
        );
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual(["MOVED-DONE"]);
        expect(
          await turnEngines(testApp(), fixture.conversationId(THREAD_TS)),
        ).toEqual([other]);
        expect(
          await turnEngines(
            testApp(),
            `slack:${OTHER_CHANNEL_ID}:${fixture.slackTs(OTHER_TS)}`,
          ),
        ).toEqual([engine]);
      });
    });

    describe("turn-lifecycle:engine-setting-round-trip", () => {
      it("moves one Conversation to the other engine and back as setConfiguration sets, removes and sets the key", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        fixture.model.reply(
          setConfiguration(other),
          "SET",
          setConfiguration(null),
          "UNSET",
          setConfiguration(other),
          "SET-AGAIN",
          "LAST",
        );
        const asks = ["1712345.010110", "1712345.010120", "1712345.010130"];

        await fixture.mention({ text: "Run on the other one.", ts: THREAD_TS });
        await fixture.drain();
        for (const [index, ts] of asks.entries()) {
          await fixture.mention({
            text: `Next ${index}.`,
            ts,
            threadTs: THREAD_TS,
          });
          await fixture.drain();
        }

        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "SET",
          "UNSET",
          "SET-AGAIN",
          "LAST",
        ]);
        expect(
          await turnEngines(testApp(), fixture.conversationId(THREAD_TS)),
        ).toEqual([engine, other, engine, other]);
      });
    });

    describe("tools-guardian:turn-engine-values", () => {
      it("refuses a turn.engine that names no engine, and runs on the install's engine when a stored value names none", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        fixture.model.reply(setConfiguration("fast"), "REFUSED", "FELL-BACK");

        await fixture.mention({ text: "Run fast.", ts: THREAD_TS });
        await fixture.drain();
        // A value stored before the check, or by hand.
        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        await testApp()
          .sql.db()
          .update(juniorLocationConfigurations)
          .set({ value: JSON.stringify("fast") })
          .where(eq(juniorLocationConfigurations.key, "turn.engine"));
        await fixture.mention({
          text: "And now?",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const [, refused] = fixture.model.agentPrompts();
        expect(JSON.stringify(refused!.messages.at(-1))).toContain(
          'Configuration key \\"turn.engine\\" takes one of: main, core',
        );
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["REFUSED", "FELL-BACK"]);
        expect(
          await turnEngines(testApp(), fixture.conversationId(THREAD_TS)),
        ).toEqual([engine, engine]);
        expect(
          records.filter(
            (record) => record.eventName === "turn.engine.config_invalid",
          ),
        ).toContainEqual(
          expect.objectContaining({
            level: "warn",
            attributes: expect.objectContaining({
              "app.turn.engine_source": "channel",
            }),
          }),
        );
      });
    });

    describe("turn-lifecycle:engine-setting-queued-input", () => {
      it("runs input that a Conversation gets after its place moves on the new engine, once the old engine's Turn ends", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const first = heldReply("OLD-DONE");
        fixture.model.reply(first, "NEW-DONE");
        await fixture.mention({ text: "OLD-ASK", ts: THREAD_TS });
        await first.requested;

        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        await fixture.settleNewWork(() =>
          fixture.mention({
            text: "NEW-ASK",
            ts: NEXT_TS,
            threadTs: THREAD_TS,
          }),
        );
        expect(fixture.model.agentRequests()).toBe(1);
        first.release();
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual(["OLD-DONE", "NEW-DONE"]);
        expect(
          await turnEngines(testApp(), fixture.conversationId(THREAD_TS)),
        ).toEqual([engine, other]);
      });

      it("ends a sign-in pause of the old engine at the person's next message, which the new engine answers", async () => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        const fixture = await createEngineFixture({
          engine,
          flippable: true,
          plugins: [budgetPlugin],
        });
        fixture.model.reply(searchBudget, "IT-IS-42");
        const { conversationId, spaceId } = await startInSpace(
          fixture,
          "/eval-auth Look up the budget.",
        );
        await fixture.drain();
        const authorization = async () =>
          conversationPendingMessagesReportSchema.parse(
            await (
              await fixture.webRequest(
                `/api/conversations/${encodeURIComponent(conversationId)}/queued-messages`,
                { method: "GET" },
              )
            ).json(),
          ).authorization;
        expect(await authorization()).toBeTruthy();

        await setSpaceEngine(testApp(), spaceId, other);
        await fixture.webMessage({
          text: "Never mind. What is 17 + 25?",
          conversationId,
        });
        await fixture.drain();

        expect(await turnEngines(testApp(), conversationId)).toEqual([
          engine,
          other,
        ]);
        const ended = (await fixture.events(conversationId))
          .filter((event) => event.type === "turn_completed")
          .map((event) => event.payload["outcome"]);
        expect(ended).toEqual(["cancelled", "success"]);
        expect(await authorization()).toBeFalsy();
      });
    });

    describe("product-features:automation-engine-of-destination", () => {
      it("runs a Scheduled automation on the engine of the channel that it posts to", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        fixture.model.reply({
          text: "",
          toolCalls: [
            { name: "reply", arguments: { text: "The weekly digest." } },
          ],
        });

        const automationId = await fixture.scheduledRunDue(
          "Post the weekly digest.",
        );
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.drain();

        const runs = await fixture.automationRunConversations(automationId);
        expect(runs).toHaveLength(1);
        expect(await turnEngines(testApp(), runs[0]!)).toEqual([other]);
      });
    });

    describe("intake:watch-event-engine", () => {
      it("runs a Watch Event on the engine that its Conversation's channel now sets", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        fixture.model.reply("Watching.", "CHECKED");
        const conversationId = fixture.conversationId(THREAD_TS);
        await fixture.mention({ text: "Watch the deploy.", ts: THREAD_TS });
        await fixture.drain();

        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        await fixture.timerFires({
          conversationId,
          intent: "Check the deploy.",
        });
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(await turnEngines(testApp(), conversationId)).toEqual([
          engine,
          other,
        ]);
      });
    });
  },
);
