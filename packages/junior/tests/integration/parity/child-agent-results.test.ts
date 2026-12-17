import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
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
  resultsIn,
  rootPrompts,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { ENGINES } from "../../fixtures/engine";
import { getCapturedSlackApiCalls } from "../../msw/handlers/slack-api";

const MODEL_ERROR = { status: 400, message: "MODEL-REFUSED" };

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
        const instructions = texts.filter((text) =>
          text.includes("<current-instruction"),
        );
        expect(instructions.at(-1)).toContain(PERSON_TEXT);
      });
    });

    describe("agent-teams:result-names-people", () => {
      it("labels each mention in a child's message and result with the name that a stored Identity has", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-PEOPLE.", name: "people" })),
        );
        fixture.model.replyIn(
          "TASK-PEOPLE",
          calls(messageAgent("parent", "<@U0TEST|dcramer> commented on #7.")),
          "<@U0TEST> approved #5650. <@U0NOBODY> and @octocat commented.",
          ...SPARE_STEPS,
        );

        await run();
        for (let round = 0; round < 2; round++) {
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();
        }

        const prompts = fixture.model.agentPrompts();
        expect(
          promptWith(
            prompts,
            "&lt;@U0TEST|Test User&gt; commented on #7.\n</agent-message>",
          ),
        ).toBeDefined();
        expect(
          promptWith(
            prompts,
            "&lt;@U0TEST|Test User&gt; approved #5650. &lt;@U0NOBODY&gt; and @octocat commented.\n</agent-result>",
          ),
        ).toBeDefined();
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
      it("posts a child's final text and files to no Slack thread", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-QUIET." })),
        );
        const file = "/vercel/sandbox/child-report.txt";
        fixture.model.replyIn(
          "TASK-QUIET",
          calls({
            name: "bash",
            arguments: { command: `echo CHILD-FILE > ${file}` },
          }),
          calls({ name: "sendFiles", arguments: { files: [{ path: file }] } }),
          calls({
            name: "searchTools",
            arguments: { query: "", source: "slack", max_results: 20 },
          }),
          "CHILD-FINAL-TEXT",
          ...SPARE_STEPS,
        );

        const prompts = await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const childId = JSON.parse(rootResults(prompts, 1)[0]!).thread_id;
        expect(JSON.stringify(fixture.slackMessages())).not.toContain(
          "CHILD-FINAL-TEXT",
        );
        const childEvents = await fixture.events(childId);
        expect(JSON.stringify(childEvents)).toContain("CHILD-FINAL-TEXT");
        expect(
          promptWith(prompts, "TASK-QUIET")!.tools.map(({ name }) => name),
        ).toEqual(expect.arrayContaining(["slackThreadRead", "sendFiles"]));
        const slackCatalog = resultsIn(prompts, "TASK-QUIET").find((result) =>
          result.includes("slackListCreate"),
        );
        expect(slackCatalog).toBeDefined();
        expect(
          getCapturedSlackApiCalls().filter(({ method }) =>
            method.startsWith("files."),
          ),
        ).toEqual([]);
        expect(
          childEvents
            .filter((event) => event.type === "attachments_delivered")
            .map((event) => event.payload["attachments"]),
        ).toEqual([
          [expect.objectContaining({ filename: "child-report.txt" })],
        ]);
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
          (result) => JSON.parse(result).thread_id,
        );
        await expect(fixture.conversationMetadata(thread)).resolves.toEqual(
          expect.objectContaining({ summary: expect.any(String) }),
        );
        expect((await fixture.conversationMetadata(task))?.summary).toBeFalsy();
      });
    });
  },
);
