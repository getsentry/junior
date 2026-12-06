// The stored Conversation status that a Turn's end sets, and the progress
// time that readers show, on both Turn engines, read through the dashboard
// API.
import { describe, expect, it } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import type { AgentStep } from "../../fixtures/ai-gateway";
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
  await fixture.drain();
  return { conversationId, fixture };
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
  },
);
