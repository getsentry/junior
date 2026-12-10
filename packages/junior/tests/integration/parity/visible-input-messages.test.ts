// The visible message that each input kind stores for main's readers, such
// as the dashboard and the next Turn's thread context, on each engine.
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { isEventMessage } from "@/api/schema";
import { EVENT_MESSAGE_AUTHOR } from "@/chat/events/actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { readConversationEventPage } from "@/conversations/event-page";
import { juniorConversationEvents } from "@/db/schema";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  delegate,
  messageAgent,
  promptWith,
  startAgent,
} from "../../fixtures/agent-teams";
import { messageTexts } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { ENGINES } from "../../fixtures/engine";

const testApp = useAppContext();

type Kind =
  | "slack"
  | "web"
  | "parent message"
  | "agent message"
  | "child result"
  | "watch event"
  | "automation";

// Who writes each kind's message in main's row: a person's Identity, the
// system Identity, or none.
type Writer = "person" | "system" | "none";

// What main stores for each input kind: the row's writer, its meta keys and
// the author in its meta.
const MAIN_MESSAGES: Record<
  Kind,
  { writer: Writer; keys: string[]; author: Record<string, unknown> }
> = {
  slack: {
    writer: "person",
    keys: [
      "attachmentCount",
      "author",
      "explicitMention",
      "imagesHydrated",
      "slackFileIds",
      "slackTs",
      "source",
      "trustedAuthor",
    ],
    author: { isBot: false, userId: "U0TEST" },
  },
  web: {
    writer: "person",
    keys: ["author", "explicitMention", "replied", "source", "trustedAuthor"],
    author: { email: "alice@example.com" },
  },
  "parent message": {
    writer: "system",
    keys: ["author", "explicitMention", "replied", "requestText"],
    author: { fullName: "Parent agent", isBot: true },
  },
  "agent message": {
    writer: "system",
    keys: [
      "author",
      "eventIdentifier",
      "eventNamespace",
      "eventType",
      "explicitMention",
      "replied",
      "trustedSummary",
    ],
    author: EVENT_MESSAGE_AUTHOR,
  },
  "child result": {
    writer: "system",
    keys: [
      "author",
      "eventIdentifier",
      "eventNamespace",
      "eventStatus",
      "eventType",
      "explicitMention",
      "replied",
      "trustedSummary",
    ],
    author: EVENT_MESSAGE_AUTHOR,
  },
  "watch event": {
    writer: "system",
    keys: [
      "author",
      "eventIdentifier",
      "eventNamespace",
      "eventType",
      "eventWatchId",
      "explicitMention",
      "replied",
      "trustedSummary",
    ],
    author: EVENT_MESSAGE_AUTHOR,
  },
  automation: {
    writer: "none",
    keys: [
      "attachmentCount",
      "author",
      "explicitMention",
      "imagesHydrated",
      "slackFileIds",
      "source",
    ],
    author: { isBot: true, userId: "scheduler" },
  },
};

// The input kind of a stored user message, by its Conversation and text.
function kindOf(conversationId: string, text: string): Kind {
  if (conversationId.startsWith("agent-dispatch:")) return "automation";
  if (conversationId.startsWith("local:web:")) return "web";
  if (text.startsWith("<parent-agent-task")) return "parent message";
  if (text.startsWith("<agent-message")) return "agent message";
  if (text.startsWith("<agent-result")) return "child result";
  if (text.startsWith('<task about="Timer"')) return "watch event";
  return "slack";
}

function writerOf(actorIdentityId: string | null): Writer {
  if (actorIdentityId === null) return "none";
  return actorIdentityId === SYSTEM_IDENTITY_ID ? "system" : "person";
}

// The stored user messages of every Conversation: each one's kind, writer,
// meta keys and author.
async function storedMessages() {
  const rows = await testApp()
    .sql.db()
    .select({
      actorIdentityId: juniorConversationEvents.actorIdentityId,
      conversationId: juniorConversationEvents.conversationId,
      payload: juniorConversationEvents.payload,
    })
    .from(juniorConversationEvents)
    .where(eq(juniorConversationEvents.type, "message"))
    .orderBy(asc(juniorConversationEvents.seq));
  return rows.flatMap(({ actorIdentityId, conversationId, payload }) => {
    if (payload["role"] !== "user") return [];
    const meta = (payload["meta"] ?? {}) as Record<string, unknown>;
    return [
      {
        kind: kindOf(conversationId, String(payload["text"])),
        writer: writerOf(actorIdentityId),
        keys: Object.keys(meta).sort(),
        author: meta["author"],
      },
    ];
  });
}

const settle = async (
  fixture: Awaited<ReturnType<typeof delegate>>["fixture"],
) => {
  for (let round = 0; round < 3; round++) {
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
  }
};

describe.each(ENGINES)(
  "visible input messages on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("intake:visible-message-shape", () => {
      it("stores each input kind's visible message with main's meta and author", async () => {
        // Main reads a child's message and a result that arrive together
        // as one Message, so the message comes from a later child.
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-DONE." })),
        );
        fixture.model.replyIn("TASK-DONE", "DONE-DONE", ...SPARE_STEPS);
        fixture.model.replyIn(
          "NOTE-ASK",
          calls(startAgent({ task: "TASK-NOTE." })),
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "TASK-NOTE",
          calls(messageAgent("parent", "NOTE-SENT")),
          "NOTE-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("WEB-ASK", "WEB-DONE");
        fixture.model.replyIn("AUTOMATION-TASK", "AUTOMATION-DONE");
        await run();
        await settle(fixture);
        await fixture.mention({
          text: "NOTE-ASK",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await settle(fixture);
        await fixture.timerFires({
          conversationId: fixture.conversationId(THREAD_TS),
          intent: "TIMER-INTENT",
        });
        await settle(fixture);
        await fixture.webMessage({ text: "WEB-ASK" });
        await fixture.scheduledRunDue("AUTOMATION-TASK.");
        await settle(fixture);

        const stored = await storedMessages();
        expect(new Set(stored.map(({ kind }) => kind))).toEqual(
          new Set(Object.keys(MAIN_MESSAGES)),
        );
        for (const message of stored) {
          const main = MAIN_MESSAGES[message.kind];
          expect(message).toMatchObject({
            kind: message.kind,
            writer: main.writer,
            keys: main.keys,
            author: expect.objectContaining(main.author),
          });
        }
      });
    });

    describe("agent-teams:result-stored-as-event", () => {
      it("shows a child's result as an Event, not as the person's message", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-STORED." })),
        );
        fixture.model.replyIn("TASK-STORED", "STORED-DONE", ...SPARE_STEPS);
        await run();
        await settle(fixture);

        const rootId = fixture.conversationId(THREAD_TS);
        const page = await readConversationEventPage(testApp(), {
          canExposePayload: true,
          conversationId: rootId,
          limit: 200,
        });
        const result = page.events
          .map((event) => event.data)
          .find(
            (data) =>
              data.type === "message" && data.text?.includes("STORED-DONE"),
          );
        expect(result?.type === "message" && isEventMessage(result)).toBe(true);
        expect(result).not.toHaveProperty("actorIdentityId");

        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        const followUp = messageTexts(
          promptWith(fixture.model.agentPrompts(), "FOLLOW-UP")!,
        ).join("\n");
        expect(followUp).toContain(PERSON_TEXT);
        const threadContext =
          followUp.match(/<thread-context[^]*?<\/thread-context>/g) ?? [];
        expect(threadContext.join()).not.toContain("STORED-DONE");
      });
    });
  },
);
