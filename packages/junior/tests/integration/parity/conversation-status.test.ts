// The stored Conversation status that a Turn's end sets, and the execution
// state that readers show, on both Turn engines, read through the dashboard
// API.
import { eq } from "drizzle-orm";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import {
  acceptedConversationMessageSchema,
  archiveConversationsResponseSchema,
} from "@/api/schema";
import {
  conversationExecutionStatusSql,
  conversationIsActiveSql,
} from "@/conversations/sql/status";
import { juniorConversations } from "@/db/schema";
import { AUTO_ARCHIVE_DEFAULT_GRACE_HOURS } from "@/db/schema/users";
import { heldReply, type AgentStep } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { mswServer } from "../../msw/server";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const testApp = useAppContext();

const THREAD_TS = "1712345.000700";
const CHATTER_TS = "1712345.000800";
const LATER_CHATTER_TS = "1712345.000900";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const ASK: AgentStep = {
  text: "",
  toolCalls: [
    {
      name: "askUserQuestion",
      arguments: {
        questions: [
          {
            question: "Ship it?",
            header: "Ship",
            options: [
              { label: "Ship (Recommended)", description: "Ship now." },
              { label: "Hold", description: "Wait a day." },
            ],
          },
        ],
      },
    },
  ],
};
const NO_REPLY: AgentStep = {
  text: "",
  toolCalls: [{ name: "noReply", arguments: {} }],
};

/** A new private web Conversation whose first Turn ran to its end. */
async function webConversation(engine: Engine, ...steps: AgentStep[]) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(...(steps.length ? steps : ["FIRST-DONE"]));
  const conversationId = await startWebConversation(fixture);
  await fixture.drain();
  return { conversationId, fixture };
}

/** The stored status and the active state that readers show. */
async function readerStatus(conversationId: string) {
  const [row] = await testApp()
    .sql.db()
    .select({
      active: conversationIsActiveSql(juniorConversations),
      execution: conversationExecutionStatusSql(juniorConversations),
      status: juniorConversations.status,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return row;
}

/** The person starts a private web Conversation. */
async function startWebConversation(fixture: Fixture) {
  const response = await fixture.webRequest("/api/conversations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotencyKey: "first",
      message: "WEB-FIRST",
      visibility: "private",
    }),
  });
  const { conversationId } = acceptedConversationMessageSchema.parse(
    await response.json(),
  );
  return conversationId;
}

/** The person sends a second message, and its Turn runs to its end. */
async function sendSecondMessage(fixture: Fixture, conversationId: string) {
  await postSecondMessage(fixture, conversationId);
  await fixture.drain();
}

/** The person sends a second message, with no drain. */
async function postSecondMessage(fixture: Fixture, conversationId: string) {
  await fixture.webRequest(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotencyKey: "second", message: "WEB-SECOND" }),
    },
  );
}

/** The Conversation's detail, as the dashboard reads it. */
async function detail(fixture: Fixture, conversationId: string) {
  const response = await fixture.webRequest(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { method: "GET" },
  );
  return (await response.json()) as { lastProgressAt: string; status: string };
}

describe.each(ENGINES)(
  "Conversation status on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:inbox-ask-marks-conversation-waiting", () => {
      it("needs input after a Turn that asked a question ends", async () => {
        const { conversationId, fixture } = await webConversation(
          engine,
          ASK,
          NO_REPLY,
        );

        expect((await detail(fixture, conversationId)).status).toBe(
          "needs_input",
        );
      });
    });

    describe("turn-lifecycle:status-live-watch-idle", () => {
      it("is idle, not done, after a Turn that ends while a Watch is live", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "WATCHING");
        const conversationId = await startWebConversation(fixture);
        await step.requested;
        // The Turn starts a Watch, as `watchEvents` does.
        await fixture.watch({
          conversationId,
          events: ["deploy.finished"],
          expiresAtMs: Date.now() + 3_600_000,
          identifier: "deploy-1",
          intent: "Tell the person when the deploy finishes.",
          label: "Deploy 1",
          namespace: "parity-watched-deploys",
          resourceType: "deploy",
        });
        step.release();
        await fixture.drain();

        expect((await detail(fixture, conversationId)).status).toBe("idle");
      });
    });

    describe("turn-lifecycle:status-watch-read-after-reply-posts", () => {
      // Main's run posts a Slack reply, then main reads the Watches
      // (chat/runtime/turn-execution.ts:executeTurn).
      it("is done when the person cancels its Watch while its reply posts", async () => {
        const fixture = await createEngineFixture({ engine });
        const conversationId = fixture.conversationId(THREAD_TS);
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "WATCHING");
        await fixture.linkSlackUser();
        let watchId = "";
        let cancelled = false;
        const watched = step.requested.then(async () => {
          watchId = (
            await fixture.watch({
              conversationId,
              events: ["deploy.finished"],
              expiresAtMs: Date.now() + 3_600_000,
              identifier: "deploy-1",
              intent: "Tell the person when the deploy finishes.",
              label: "Deploy 1",
              namespace: "parity-watched-deploys",
              resourceType: "deploy",
            })
          ).id;
          step.release();
        });
        mswServer.use(
          http.post(
            "https://slack.com/api/chat.postMessage",
            async ({ request }) => {
              if ((await request.clone().text()).includes("WATCHING")) {
                const response = await fixture.webRequest(
                  `/api/conversations/${encodeURIComponent(conversationId)}/watches/${encodeURIComponent(watchId)}`,
                  { method: "DELETE" },
                );
                cancelled = response.ok;
              }
              // Falls through to the Slack handler, which records the post.
              return undefined;
            },
            { once: true },
          ),
        );
        await fixture.mention({ text: "Watch the deploy.", ts: THREAD_TS });
        await fixture.drain();
        await watched;

        expect(cancelled).toBe(true);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["WATCHING"]);
        expect((await detail(fixture, conversationId)).status).toBe("done");
      });
    });

    describe("turn-lifecycle:status-last-progress-moves-on-input", () => {
      it("moves lastProgressAt when a message waits for a running Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply("FIRST-DONE");
        fixture.model.reply(step, "SECOND-DONE");
        let sentAt = 0;
        let last = 0;
        let conversationId = "";
        const sent = step.requested.then(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          sentAt = Date.now();
          await postSecondMessage(fixture, conversationId);
          last = Date.parse(
            (await detail(fixture, conversationId)).lastProgressAt,
          );
          step.release();
        });
        conversationId = await startWebConversation(fixture);
        await fixture.drain();
        await sent;
        await fixture.drain();

        expect(last).toBeGreaterThanOrEqual(sentAt);
      });
    });

    describe("turn-lifecycle:status-last-progress-moves-on-stop", () => {
      it("moves lastProgressAt when a stop drops a waiting message", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply("FIRST-DONE");
        fixture.model.reply(step, "SECOND-DONE");
        let stoppedAt = 0;
        let last = 0;
        let conversationId = "";
        const stopped = step.requested.then(async () => {
          await postSecondMessage(fixture, conversationId);
          await new Promise((resolve) => setTimeout(resolve, 20));
          stoppedAt = Date.now();
          await fixture.webRequest(
            `/api/conversations/${encodeURIComponent(conversationId)}/stop`,
            { method: "POST" },
          );
          last = Date.parse(
            (await detail(fixture, conversationId)).lastProgressAt,
          );
          step.release();
        });
        conversationId = await startWebConversation(fixture);
        await fixture.drain();
        await stopped;
        await fixture.drain();

        expect(last).toBeGreaterThanOrEqual(stoppedAt);
      });
    });

    describe("turn-lifecycle:status-last-progress-moves", () => {
      it("moves lastProgressAt when a later Turn runs", async () => {
        const { conversationId, fixture } = await webConversation(engine);
        const first = Date.parse(
          (await detail(fixture, conversationId)).lastProgressAt,
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        const sentAt = Date.now();
        fixture.model.reply("SECOND-DONE");
        await sendSecondMessage(fixture, conversationId);

        const last = Date.parse(
          (await detail(fixture, conversationId)).lastProgressAt,
        );
        expect(last).toBeGreaterThan(first);
        expect(last).toBeGreaterThanOrEqual(sentAt);
      });
    });

    describe("turn-lifecycle:status-failed-execution-reset", () => {
      it("archives as done after a later Turn ends main's failed execution", async () => {
        const { conversationId, fixture } = await webConversation(engine);
        // Main's execution ran out of retries before this Turn, such as one
        // left from before a switch of the Turn engine.
        await testApp()
          .sql.db()
          .update(juniorConversations)
          .set({ executionStatus: "failed" })
          .where(eq(juniorConversations.conversationId, conversationId));
        fixture.model.reply("SECOND-DONE");
        await sendSecondMessage(fixture, conversationId);

        vi.useFakeTimers({
          toFake: ["Date"],
          now: Date.now() + (AUTO_ARCHIVE_DEFAULT_GRACE_HOURS + 1) * 3_600_000,
        });
        const archived = await fixture
          .webRequest("/api/conversations/archive", {
            body: JSON.stringify({ filter: "done" }),
            headers: { "content-type": "application/json" },
            method: "POST",
          })
          .finally(() => {
            vi.useRealTimers();
          });
        expect(
          archiveConversationsResponseSchema.parse(await archived.json()),
        ).toEqual({
          conversations: [{ conversationId, archivedAt: expect.any(String) }],
        });
      });
    });

    describe("turn-lifecycle:status-held-thread-message-working", () => {
      it("is working while a thread message with no mention waits for its reply decision", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "passive-routing": true },
        });
        fixture.model.reply("Deploy is done.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();
        const conversationId = fixture.conversationId(THREAD_TS);
        fixture.model.decide({ route: "stay_quiet" });
        let held: Awaited<ReturnType<typeof readerStatus>>;
        await fixture.together(async () => {
          await fixture.threadMessage({
            text: "nice, lunch after this?",
            ts: CHATTER_TS,
            threadTs: THREAD_TS,
          });
          held = await readerStatus(conversationId);
        });
        await fixture.drain();

        expect(held!).toEqual({
          active: true,
          execution: "pending",
          status: "working",
        });
        // As main's work that ends with no Turn end, a skip leaves `idle`.
        expect(await readerStatus(conversationId)).toEqual({
          active: false,
          execution: "idle",
          status: "idle",
        });
      });

      it("is working while a message held during another's decision waits for its own", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "passive-routing": true },
        });
        fixture.model.reply("Deploy is done.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();
        const conversationId = fixture.conversationId(THREAD_TS);
        const first = fixture.model.decideHeld({ route: "stay_quiet" });
        const second = fixture.model.decideHeld({ route: "stay_quiet" });
        await fixture.threadMessage({
          text: "nice, lunch after this?",
          ts: CHATTER_TS,
          threadTs: THREAD_TS,
        });
        const drained = fixture.drain();
        await first.requested;
        await fixture.threadMessage({
          text: "and coffee?",
          ts: LATER_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        first.release();
        await second.requested;
        const held = await readerStatus(conversationId);
        second.release();
        await drained;

        // Main's worker decides the later message in the same run, so its
        // execution reads `running`; core's reads `pending`.
        expect({ active: held?.active, status: held?.status }).toEqual({
          active: true,
          status: "working",
        });
        expect(await readerStatus(conversationId)).toEqual({
          active: false,
          execution: "idle",
          status: "idle",
        });
      });
    });
  },
);
