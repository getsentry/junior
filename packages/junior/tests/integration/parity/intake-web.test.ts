// A signed-in viewer's dashboard messages, on each engine: a new
// Conversation, a retry, a refused empty message, a message that a running
// Turn takes, and the privacy of its Source.
import { describe, expect, it } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  promptWith,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function post(fixture: Fixture, path: string, body: unknown) {
  const response = await fixture.webRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return acceptedConversationMessageSchema.parse(await response.json());
}

const messagesOf = (path: string) => `${path}/messages`;
const conversationPath = (id: string) =>
  `/api/conversations/${encodeURIComponent(id)}`;

/** The person messages that the Conversation's events hold. */
async function personMessages(fixture: Fixture, conversationId: string) {
  return (await fixture.events(conversationId))
    .filter(
      (event) => event.type === "message" && event.payload["role"] === "user",
    )
    .map((event) => ({
      messageId: event.payload["messageId"],
      text: event.payload["text"],
      author: (event.payload["meta"] as { author?: unknown } | undefined)
        ?.author,
    }));
}

async function startedTurns(fixture: Fixture, conversationId: string) {
  return (await fixture.events(conversationId)).filter(
    (event) => event.type === "turn_started",
  );
}

// As the Turn context escapes it.
const MEMORY_WRITE_REFUSAL =
  "Only a person&apos;s message in a public Conversation can write memory.";

/** The last model request disables memory writes, as a private Source does. */
const privateSource = (fixture: Fixture) =>
  JSON.stringify(fixture.model.agentPrompts().at(-1)?.messages).includes(
    MEMORY_WRITE_REFUSAL,
  );

/** A new private Conversation whose first Turn waits after one step. */
async function runningConversation(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE", "SECOND-DONE");
  const first = await post(fixture, "/api/conversations", {
    idempotencyKey: "first",
    message: "WEB-FIRST",
    visibility: "private",
    title: "Deploy check",
  });
  await step.requested;
  return { fixture, first, release: step.release };
}

describe.each(ENGINES)(
  "dashboard intake on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:web-create-conversation", () => {
      it("creates a private root with its title and runs the first message", async () => {
        const { fixture, first, release } = await runningConversation(engine);
        release();
        await fixture.drain();

        expect(first.status).toBe("accepted");
        const detail = await (
          await fixture.webRequest(conversationPath(first.conversationId), {})
        ).json();
        expect(detail).toMatchObject({
          displayTitle: "Deploy check",
          visibility: "private",
        });
        expect(await startedTurns(fixture, first.conversationId)).toHaveLength(
          1,
        );
        expect(
          (await personMessages(fixture, first.conversationId)).map(
            (message) => message.text,
          ),
        ).toEqual(["WEB-FIRST"]);
      });

      it("makes a new root public by default", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("DONE");
        const created = await post(fixture, "/api/conversations", {
          idempotencyKey: "public",
          message: "WEB-PUBLIC",
        });
        await fixture.drain();

        const detail = await (
          await fixture.webRequest(conversationPath(created.conversationId), {})
        ).json();
        expect(detail.visibility).toBe("public");
      });
    });

    describe("intake:web-idempotency", () => {
      it("returns the same Conversation and message for a retry, and runs it once", async () => {
        const { fixture, first, release } = await runningConversation(engine);
        const retry = await post(fixture, "/api/conversations", {
          idempotencyKey: "first",
          message: "WEB-FIRST",
          visibility: "private",
          title: "Deploy check",
        });
        release();
        await fixture.drain();

        expect(retry).toEqual({ ...first, status: "duplicate" });
        expect(await startedTurns(fixture, first.conversationId)).toHaveLength(
          1,
        );
        expect(
          await personMessages(fixture, first.conversationId),
        ).toHaveLength(1);
      });
    });

    describe("intake:web-empty-message-refused", () => {
      it("refuses a message with no text and no files and stores nothing", async () => {
        const fixture = await createEngineFixture({ engine });

        await expect(
          post(fixture, "/api/conversations", {
            idempotencyKey: "empty",
            message: "   ",
          }),
        ).rejects.toThrow('returned 400: {"error":"Invalid request body."}');
        await fixture.drain();
        const feed = await (
          await fixture.webRequest("/api/conversations", {})
        ).json();
        expect(JSON.stringify(feed)).not.toContain("local:web:");
        expect(fixture.model.agentRequests()).toBe(0);
      });
    });

    describe("intake:web-message-steers", () => {
      it("gives a message to the running Turn at its next step", async () => {
        const { fixture, first, release } = await runningConversation(engine);
        await post(
          fixture,
          messagesOf(conversationPath(first.conversationId)),
          {
            idempotencyKey: "steer",
            message: "WEB-STEER",
          },
        );
        release();
        await fixture.drain();

        expect(await startedTurns(fixture, first.conversationId)).toHaveLength(
          1,
        );
        expect(
          fixture.model
            .agentPrompts()
            .map((prompt) =>
              messageTexts(prompt).some((text) => text.includes("WEB-STEER")),
            ),
        ).toEqual([false, true]);
      });
    });

    describe("intake:web-actor", () => {
      it("runs a dashboard message as the signed-in User", async () => {
        const { fixture, first, release } = await runningConversation(engine);
        release();
        await fixture.drain();

        const [message] = await personMessages(fixture, first.conversationId);
        expect(message?.author).toMatchObject({
          email: "alice@example.com",
          userName: "alice",
        });
        const actor = messageTexts(fixture.model.agentPrompts()[0]!)
          .join("\n")
          .match(/<actor>\n- user_name: alice\n- user_id: ([^\n]+)\n<\/actor>/);
        expect(actor?.[1]).toBe(
          (message?.author as { userId?: string } | undefined)?.userId,
        );
      });
    });

    describe("intake:web-message-id-matches-transcript", () => {
      it("keeps the API's message id in the transcript", async () => {
        const { fixture, first, release } = await runningConversation(engine);
        const steer = await post(
          fixture,
          messagesOf(conversationPath(first.conversationId)),
          { idempotencyKey: "steer", message: "WEB-STEER" },
        );
        release();
        await fixture.drain();

        expect(
          (await personMessages(fixture, first.conversationId)).map(
            (message) => message.messageId,
          ),
        ).toEqual([first.messageId, steer.messageId]);
      });
    });

    describe("intake:web-source-privacy", () => {
      it("gives a root's message its Conversation's privacy", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("PUBLIC-DONE", "PRIVATE-DONE");
        await post(fixture, "/api/conversations", {
          idempotencyKey: "public",
          message: "WEB-PUBLIC",
          visibility: "public",
        });
        await fixture.drain();
        expect(privateSource(fixture)).toBe(false);
        await post(fixture, "/api/conversations", {
          idempotencyKey: "private",
          message: "WEB-PRIVATE",
          visibility: "private",
        });
        await fixture.drain();

        expect(privateSource(fixture)).toBe(true);
      });

      it("makes a message to a public root's Thread private", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("IN-THREAD", "THREAD-DONE");
        fixture.model.replyIn("TASK-THREAD", "TASK-DONE");
        fixture.model.reply(
          calls(
            startAgent({ task: "TASK-THREAD.", title: "Dig", kind: "thread" }),
          ),
          "Started.",
          ...SPARE_STEPS,
        );
        await fixture.webMessage({ text: PERSON_TEXT });
        await fixture.drain();
        const threadId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id as string;
        await fixture.webMessage({
          text: "IN-THREAD",
          conversationId: threadId,
        });
        await fixture.drain();

        const threadPrompt = promptWith(
          fixture.model.agentPrompts(),
          "IN-THREAD",
        );
        expect(JSON.stringify(threadPrompt?.messages)).toContain(
          MEMORY_WRITE_REFUSAL,
        );
      });
    });
  },
);
