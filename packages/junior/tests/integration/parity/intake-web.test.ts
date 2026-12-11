// A signed-in viewer's dashboard messages, on each engine: a new
// Conversation, a retry, a refused empty message, a message that a running
// Turn takes, and the privacy of its Source.
import { describe, expect, it } from "vitest";
import { eq, max } from "drizzle-orm";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { conversationPendingMessagesReportSchema } from "@/conversations/schema/pending-messages";
import { juniorConversationReadPositions } from "@/db/schema/conversation-read-positions";
import { juniorConversationEvents } from "@/db/schema/conversation-events";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { useAppContext } from "../../fixtures/app-context";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  callEach,
  calls,
  resultsIn,
  rootResults,
  startAgent,
  toolResults,
} from "../../fixtures/agent-teams";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();

const ASK_SHIP = {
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
              { label: "Ship", description: "Ship now." },
              { label: "Hold", description: "Wait a day." },
            ],
          },
        ],
      },
    },
  ],
};
const NO_REPLY = { text: "", toolCalls: [{ name: "noReply", arguments: {} }] };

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

const MEMORY_WRITE_REFUSAL =
  "memory_createMemory is disabled in this Turn. Only a person's message in a public Conversation can write memory.";
// A first step that tries a memory write, which a private Source refuses.
const MEMORY_PROBE = callEach([], ["memory_createMemory"]);
const refusesMemory = (results: string[]) =>
  results.some((result) => result.startsWith(MEMORY_WRITE_REFUSAL));

/** The last model request shows a refused memory write. */
const privateSource = (fixture: Fixture) =>
  refusesMemory(toolResults(fixture.model.agentPrompts().at(-1)));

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
        ).rejects.toThrow(
          'returned 400: {"error":"Invalid request body. Add a message or a file."}',
        );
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
        const pending = await fixture.webRequest(
          `${conversationPath(first.conversationId)}/queued-messages`,
          { method: "GET" },
        );
        const { messages } = conversationPendingMessagesReportSchema.parse(
          await pending.json(),
        );
        // Until the Turn reads it, the steer is pending under the same id.
        expect(
          messages.map((message) => [
            message.messageId,
            message.delivery,
            "text" in message ? message.text : undefined,
          ]),
        ).toEqual([[steer.messageId, "interrupt", "WEB-STEER"]]);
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
        fixture.model.reply(
          MEMORY_PROBE,
          "PUBLIC-DONE",
          MEMORY_PROBE,
          "PRIVATE-DONE",
        );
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

      // A Thread stores its public root's visibility, so a person's message
      // in it is a message in a public Conversation.
      it("gives a message to a public root's Thread the Thread's privacy", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("IN-THREAD", MEMORY_PROBE, "THREAD-DONE");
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

        const results = resultsIn(fixture.model.agentPrompts(), "IN-THREAD");
        expect(results).toHaveLength(1);
        expect(refusesMemory(results)).toBe(false);
      });
    });

    describe("intake:web-reply-answers-inbox-and-marks-read", () => {
      // The viewer's Conversation, with one open question for them.
      async function askedOnWeb() {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(ASK_SHIP, NO_REPLY, "Shipping.");
        const conversationId = await fixture.webMessage({
          text: "Can we ship?",
        });
        await fixture.drain();
        return { fixture, conversationId };
      }

      async function answered(conversationId: string) {
        const db = testApp().sql.db();
        const [item] = await db
          .select()
          .from(juniorInboxItems)
          .where(eq(juniorInboxItems.ownerId, conversationId));
        const [read] = await db
          .select()
          .from(juniorConversationReadPositions)
          .where(
            eq(juniorConversationReadPositions.conversationId, conversationId),
          );
        return { status: item?.status, lastReadSeq: read?.lastReadSeq };
      }

      const lastSeq = async (conversationId: string) =>
        (
          await testApp()
            .sql.db()
            .select({ seq: max(juniorConversationEvents.seq) })
            .from(juniorConversationEvents)
            .where(eq(juniorConversationEvents.conversationId, conversationId))
        )[0]?.seq ?? 0;

      it("closes the question that a dashboard reply answers and reads to the end", async () => {
        const { fixture, conversationId } = await askedOnWeb();

        fixture.model.decide({ item_0: "answers" });
        const before = await lastSeq(conversationId);
        await fixture.webMessage({ text: "Ship it.", conversationId });
        // The reply's Turn can add events before the read moves.
        const { status, lastReadSeq } = await answered(conversationId);
        expect(status).toBe("done");
        expect(lastReadSeq).toBeGreaterThan(before);
        await fixture.drain();
      });

      it("also closes it when the wake after the save fails", async () => {
        const { fixture, conversationId } = await askedOnWeb();

        fixture.model.decide({ item_0: "answers" });
        fixture.failNextWake();
        await expect(
          fixture.webMessage({ text: "Ship it.", conversationId }),
        ).rejects.toThrow(/500/);
        expect(await answered(conversationId)).toEqual({
          status: "done",
          lastReadSeq: await lastSeq(conversationId),
        });
      });
    });
  },
);
