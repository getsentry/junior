// An Inbox answer to a question that a child Conversation asked, on each
// engine: a person's Turn in a Thread asks, and the answer starts a Turn in
// that Thread, tied to the ask.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  promptWith,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import { messageTexts } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const testApp = useAppContext();

const QUESTIONS = [
  {
    question: "Who should own the login bug?",
    header: "Owner",
    options: [
      { label: "Bob", description: "He wrote the login form." },
      { label: "Cy", description: "She owns auth." },
    ],
  },
];

describe.each(ENGINES)(
  "child agent Inbox answers on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:inbox-answer-to-asker", () => {
      it("gives a Thread the answer to its own question, tied to its ask", async () => {
        const fixture = await createEngineFixture({ engine });
        // Later requests hold earlier texts, so the newest text routes first.
        fixture.model.replyIn(
          "PERSON-ASKS",
          calls({
            name: "askUserQuestion",
            arguments: { questions: QUESTIONS },
          }),
          "Asked.",
          "ANSWER-USED",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("TASK-OWNER", "Thread ready.", ...SPARE_STEPS);
        fixture.model.reply(
          calls(
            startAgent({ task: "TASK-OWNER.", title: "Owner", kind: "thread" }),
          ),
          "Started.",
          ...SPARE_STEPS,
        );
        const settle = async () => {
          await fixture.drain();
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();
        };
        await fixture.webMessage({ text: PERSON_TEXT });
        await settle();
        const threadId: string = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id;

        await fixture.webMessage({
          text: "PERSON-ASKS",
          conversationId: threadId,
        });
        await settle();
        const items = await testApp()
          .sql.db()
          .select()
          .from(juniorInboxItems)
          .where(eq(juniorInboxItems.ownerId, threadId));
        expect(items).toEqual([
          expect.objectContaining({ kind: "action", status: "open" }),
        ]);
        await fixture.webRequest(`/api/inbox-items/${items[0]!.id}/actions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "submit",
            answer: { values: { q1: ["Bob"] } },
          }),
        });
        await settle();

        const toolUseId = items[0]!.subjectId.split(":").at(-1);
        const answered = fixture.model
          .agentPrompts()
          .filter((prompt) =>
            messageTexts(prompt).some((text) =>
              text.startsWith(`<question-answer tool_use_id="${toolUseId}">`),
            ),
          );
        expect(answered).toHaveLength(1);
        expect(promptWith(answered, "PERSON-ASKS")).toBe(answered[0]);
        expect(messageTexts(answered[0]!).at(-1)).toBe(
          [
            `<question-answer tool_use_id="${toolUseId}">`,
            "Answered by: alice@example.com",
            'The person has answered your questions: "Who should own the login bug?"="Bob"',
            "You can now continue with their answers in mind.",
            "</question-answer>",
          ].join("\n"),
        );
        expect(JSON.stringify(await fixture.events(threadId))).toContain(
          "ANSWER-USED",
        );
      });
    });
  },
);
