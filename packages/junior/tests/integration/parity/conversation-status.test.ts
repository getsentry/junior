// The stored Conversation status that a Turn's end sets, and the progress
// time that readers show, on both Turn engines, read through the dashboard
// API.
import { describe, expect, it } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { heldReply, type AgentStep } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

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

    describe("turn-lifecycle:status-last-progress-moves", () => {
      it("moves lastProgressAt when a later Turn runs", async () => {
        const { conversationId, fixture } = await webConversation(engine);
        const first = Date.parse(
          (await detail(fixture, conversationId)).lastProgressAt,
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        const sentAt = Date.now();
        fixture.model.reply("SECOND-DONE");
        await fixture.webRequest(
          `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              idempotencyKey: "second",
              message: "WEB-SECOND",
            }),
          },
        );
        await fixture.drain();

        const last = Date.parse(
          (await detail(fixture, conversationId)).lastProgressAt,
        );
        expect(last).toBeGreaterThan(first);
        expect(last).toBeGreaterThanOrEqual(sentAt);
      });
    });
  },
);
