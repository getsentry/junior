// What a child agent's Turns send to its parent: blocked and failed results,
// results from nested and parallel children, the Actor of the parent's Turn,
// and what stays in the child's own Conversation, on each engine.
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { isEventMessage } from "@/api/schema";
import { EVENT_MESSAGE_AUTHOR } from "@/chat/events/actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import {
  AGENT_MESSAGE_EVENT_TYPE,
  AGENT_UPDATE_EVENT_TYPE,
} from "@/chat/child-agents/result-event-type";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { readConversationEventPage } from "@/conversations/event-page";
import { juniorConversationEvents } from "@/db/schema";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  delegate,
  executeTool,
  messageAgent,
  promptWith,
  resultChild,
  rootPrompts,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { ENGINES } from "../../fixtures/engine";

const testApp = useAppContext();

const MODEL_ERROR = { status: 400, message: "MODEL-REFUSED" };

// Each distinct agent result that the requests show, oldest first.
function agentResults(prompts: readonly AgentPrompt[]): string[] {
  return [
    ...new Set(
      prompts.flatMap((prompt) =>
        messageTexts(prompt).flatMap(
          (text) =>
            text.match(/<agent-result [^>]*>[^]*?<\/agent-result>/g) ?? [],
        ),
      ),
    ),
  ];
}

// A Conversation's stored messages and the Identity that wrote each one.
async function messageRows(conversationId: string) {
  return await testApp()
    .sql.db()
    .select({
      actorIdentityId: juniorConversationEvents.actorIdentityId,
      payload: juniorConversationEvents.payload,
    })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.type, "message"),
      ),
    )
    .orderBy(asc(juniorConversationEvents.seq));
}

// The `<actor>` block of the first request whose messages contain `text`.
function actorOf(prompts: readonly AgentPrompt[], text: string) {
  return messageTexts(promptWith(prompts, text)!)[0]!.match(
    /<actor>[^]*?<\/actor>/,
  )?.[0];
}

describe.each(ENGINES)(
  "child agent results on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:result-blocked", () => {
      it("gives the parent a blocked result with what is missing", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-BLOCKED.", name: "blocked" })),
        );
        fixture.model.replyIn(
          "TASK-BLOCKED",
          calls({
            name: "reportBlocked",
            arguments: { missing: "NEEDS-DEPLOY-ACCESS" },
          }),
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(agentResults(fixture.model.agentPrompts())).toEqual([
          expect.stringMatching(
            /^<agent-result [^>]*name="blocked" [^>]*status="blocked"[^>]*>[^]*NEEDS-DEPLOY-ACCESS[^]*<\/agent-result>$/,
          ),
        ]);
      });
    });

    describe("agent-teams:result-failed", () => {
      it("gives the parent a failed result when the child's model request fails", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-FAILING.", name: "failing" })),
        );
        fixture.model.replyIn(
          "TASK-FAILING",
          { text: "", error: MODEL_ERROR },
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(agentResults(fixture.model.agentPrompts())).toEqual([
          expect.stringMatching(
            /^<agent-result [^>]*name="failing" [^>]*status="failed"/,
          ),
        ]);
      });
    });

    describe("agent-teams:result-parallel-independent", () => {
      it("keeps a sibling's history and result apart from a failing child", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({ task: "TASK-GOOD.", name: "good" }),
            startAgent({ task: "TASK-BAD.", name: "bad" }),
          ),
        );
        fixture.model.replyIn("TASK-GOOD", "GOOD-DONE", ...SPARE_STEPS);
        fixture.model.replyIn(
          "TASK-BAD",
          { text: "", error: MODEL_ERROR },
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(
          messageTexts(promptWith(prompts, "TASK-GOOD")!).join(),
        ).not.toContain("TASK-BAD");
        const results = agentResults(prompts);
        expect(results).toHaveLength(2);
        expect(results).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              /name="good" [^>]*status="done"[^]*GOOD-DONE/,
            ),
            expect.stringMatching(/name="bad" [^>]*status="failed"/),
          ]),
        );
      });
    });

    describe("agent-teams:result-nested-propagation", () => {
      it("runs a grandchild's result on its parent child, whose result reaches the root", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-MIDDLE.", name: "middle" })),
        );
        fixture.model.replyIn(
          "GRAND-DONE\n</agent-result>",
          "MIDDLE-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "TASK-MIDDLE",
          calls(startAgent({ task: "TASK-GRAND.", name: "grand" })),
          "MIDDLE-STARTED",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("TASK-GRAND", "GRAND-DONE", ...SPARE_STEPS);

        await run();
        for (let round = 0; round < 3; round++) {
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();
        }

        const prompts = fixture.model.agentPrompts();
        const middle = promptWith(prompts, "GRAND-DONE\n</agent-result>");
        expect(messageTexts(middle!).join()).toContain("TASK-MIDDLE");
        expect(
          agentResults(rootPrompts(prompts)).some((result) =>
            /name="middle" [^>]*status="done"[^]*MIDDLE-DONE/.test(result),
          ),
        ).toBe(true);
        // The root sees its child's results, not the grandchild's.
        expect(agentResults(rootPrompts(prompts)).join()).not.toContain(
          "GRAND-DONE",
        );
      });
    });

    describe("agent-teams:result-once-per-turn", () => {
      it("gives the parent one result for each of a child's Turns", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-TWICE.", name: "twice" })),
        );
        fixture.model.replyIn("AGAIN-TWICE", "SECOND-DONE", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-TWICE", "FIRST-DONE", ...SPARE_STEPS);
        fixture.model.replyIn(
          "FOLLOW-UP",
          calls(messageAgent("twice", "AGAIN-TWICE")),
          "Sent.",
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const results = agentResults(fixture.model.agentPrompts());
        expect(results).toEqual([
          expect.stringMatching(/status="done"[^]*FIRST-DONE/),
          expect.stringMatching(/status="done"[^]*SECOND-DONE/),
        ]);
      });
    });

    describe("agent-teams:starter-watch-implicit", () => {
      it("gives the starter a child's result after any Watch would expire", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-WATCHED.", name: "watched" })),
        );
        fixture.model.replyIn("LATE-WATCHED", "LATE-DONE", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-WATCHED", "WATCHED-DONE", ...SPARE_STEPS);
        fixture.model.replyIn(
          "FOLLOW-UP",
          calls(messageAgent("watched", "LATE-WATCHED")),
          "Sent.",
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        // A Watch lasts at most 30 days.
        await fixture.advanceTime(31 * 24 * 60 * 60);
        await fixture.drain();
        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(agentResults(rootPrompts(fixture.model.agentPrompts()))).toEqual(
          [
            expect.stringMatching(
              /name="watched" [^>]*status="done"[^]*WATCHED-DONE/,
            ),
            expect.stringMatching(
              /name="watched" [^>]*status="done"[^]*LATE-DONE/,
            ),
          ],
        );
      });
    });

    describe("agent-teams:result-is-context", () => {
      it("gives the parent a result as context, not as the person's instruction", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-CONTEXT." })),
        );
        fixture.model.replyIn("TASK-CONTEXT", "CONTEXT-DONE", ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const result = promptWith(
          fixture.model.agentPrompts(),
          "CONTEXT-DONE\n</agent-result>",
        );
        const texts = messageTexts(result!);
        const input = texts.find((text) => text.includes("CONTEXT-DONE"))!;
        expect(input).toMatch(/^<agent-result /);
        expect(input).not.toContain("<current-instruction");
        // The person's instruction is still the one that they sent.
        const instructions = texts.filter((text) =>
          text.includes("<current-instruction"),
        );
        expect(instructions.at(-1)).toContain(PERSON_TEXT);
      });
    });

    describe("agent-teams:result-runs-as-child-actor", () => {
      it("runs the parent's Turn for a child's result as the child Turn's Actor", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-ACTOR." })),
        );
        fixture.model.replyIn("TASK-ACTOR", "ACTOR-DONE", ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const result = "ACTOR-DONE\n</agent-result>";
        expect(actorOf(prompts, result)).toBe(actorOf(prompts, "TASK-ACTOR"));
        expect(actorOf(prompts, result)).toContain("- user_id: U0TEST");
      });
    });

    describe("agent-teams:result-cancelled-no-update", () => {
      it("sends no result for a child Turn that its parent stopped", async () => {
        const child = heldReply(calls(executeTool("listAgents", () => ({}))));
        const stop = heldReply(calls(executeTool("stopAgent", resultChild)));
        void child.requested.then(() => stop.release());
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-CANCELLED." })),
          stop.step,
          {
            text: () => {
              fixture.model.releaseHeld();
              return "Stopped.";
            },
          },
        );
        fixture.model.replyIn("TASK-CANCELLED", child.step, ...SPARE_STEPS);

        const prompts = await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(JSON.parse(rootResults(prompts, 2)[0]!)).toMatchObject({
          stopped: true,
        });
        expect(agentResults(fixture.model.agentPrompts())).toEqual([]);
      });
    });

    describe("agent-teams:result-stored-as-event", () => {
      it("stores a child's result as an Event, not as the person's message", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-STORED." })),
        );
        fixture.model.replyIn("TASK-STORED", "STORED-DONE", ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const rootId = fixture.conversationId(THREAD_TS);
        const messages = await messageRows(rootId);
        const person = messages.find(({ payload }) =>
          String(payload["text"]).includes(PERSON_TEXT),
        );
        expect(
          messages.find(({ payload }) =>
            String(payload["text"]).includes("STORED-DONE"),
          ),
        ).toMatchObject({
          actorIdentityId: SYSTEM_IDENTITY_ID,
          payload: {
            role: "user",
            meta: {
              author: EVENT_MESSAGE_AUTHOR,
              eventType: AGENT_UPDATE_EVENT_TYPE,
              trustedSummary: expect.any(String),
            },
          },
        });
        // A row that an earlier core release wrote: no meta, and the
        // person's Identity.
        await testApp().stores.events.append(rootId, [
          {
            idempotencyKey: "message:legacy-result",
            createdAtMs: Date.now(),
            data: {
              type: "message",
              messageId: "legacy-result",
              role: "user",
              text: '<agent-result name="old" status="done">\nLEGACY-DONE\n</agent-result>',
              authorIdentityId: person!.actorIdentityId!,
            },
          },
          {
            idempotencyKey: "message:legacy-note",
            createdAtMs: Date.now(),
            data: {
              type: "message",
              messageId: "legacy-note",
              role: "user",
              text: '<agent-message source="child_agent">\nLEGACY-NOTE\n</agent-message>',
              authorIdentityId: person!.actorIdentityId!,
            },
          },
        ]);

        const page = await readConversationEventPage(testApp(), {
          canExposePayload: true,
          conversationId: rootId,
          limit: 200,
        });
        const projected = (text: string) =>
          page.events
            .map((event) => event.data)
            .find(
              (data) => data.type === "message" && data.text?.includes(text),
            );
        for (const text of ["STORED-DONE", "LEGACY-DONE"]) {
          const data = projected(text);
          expect(data?.type === "message" && isEventMessage(data)).toBe(true);
          expect(data).not.toHaveProperty("actorIdentityId");
        }
        // A child's message stays a message, as main shows it.
        expect(projected("LEGACY-NOTE")).toMatchObject({
          eventType: AGENT_MESSAGE_EVENT_TYPE,
        });
        expect(projected("LEGACY-NOTE")).not.toHaveProperty("actorIdentityId");
        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        const followUp = messageTexts(
          promptWith(fixture.model.agentPrompts(), "FOLLOW-UP")!,
        ).join("\n");
        const threadContext =
          followUp.match(/<thread-context[^]*?<\/thread-context>/g) ?? [];
        expect(threadContext.join()).not.toMatch(
          /STORED-DONE|LEGACY-DONE|LEGACY-NOTE/,
        );
      });
    });

    describe("intake:child-result-to-parent", () => {
      it("starts a parent Turn for a child's message and for its result", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-INTAKE.", name: "intake" })),
        );
        fixture.model.replyIn(
          "TASK-INTAKE",
          calls(messageAgent("parent", "INTAKE-NOTE")),
          "INTAKE-DONE",
          ...SPARE_STEPS,
        );
        const root = (await run()).length;

        for (let round = 0; round < 2; round++) {
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();
        }

        const later = fixture.model.agentPrompts().slice(root);
        expect(
          promptWith(later, "INTAKE-NOTE\n</agent-message>"),
        ).toBeDefined();
        expect(promptWith(later, "INTAKE-DONE\n</agent-result>")).toBeDefined();
      });
    });

    describe("delivery:child-final-text-stays-in-conversation", () => {
      it("posts a child's final text to no Slack thread", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-QUIET." })),
        );
        fixture.model.replyIn("TASK-QUIET", "CHILD-FINAL-TEXT", ...SPARE_STEPS);

        const prompts = await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const childId = JSON.parse(rootResults(prompts, 1)[0]!).conversation_id;
        expect(JSON.stringify(fixture.slackMessages())).not.toContain(
          "CHILD-FINAL-TEXT",
        );
        expect(JSON.stringify(await fixture.events(childId))).toContain(
          "CHILD-FINAL-TEXT",
        );
      });
    });

    describe("agent-teams:thread-summary-not-task", () => {
      it("summarizes a Thread after its task, and not a Task", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({ task: "TASK-THREADED.", title: "T", kind: "thread" }),
            startAgent({ task: "TASK-TASKED.", title: "K" }),
          ),
        );
        fixture.model.replyIn("TASK-THREADED", "Thread done.", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-TASKED", "Task done.", ...SPARE_STEPS);

        const prompts = await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const [thread, task] = rootResults(prompts, 1).map(
          (result) => JSON.parse(result).conversation_id,
        );
        await expect(fixture.conversationMetadata(thread)).resolves.toEqual(
          expect.objectContaining({ summary: expect.any(String) }),
        );
        expect((await fixture.conversationMetadata(task))?.summary).toBeFalsy();
      });
    });
  },
);
