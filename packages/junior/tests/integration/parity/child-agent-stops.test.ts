// What a parent of a child agent gets when the child stops: the `stopped`
// result of a person's stop, the To-dos it drops, the child's unread
// replies that the stop drops, and a task that never runs, on each engine.
import { installTestClock } from "@sentry/junior-testing/clock";
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  executeTool,
  listAgents,
  messageAgent,
  promptWith,
  requestsWith,
  resultChild,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const STOPPED_TEXT = "A person stopped this task.";
// The Slack person that the fixture mentions as, in the dashboard.
const SLACK_PERSON_EMAIL = "testuser@example.com";

// Each distinct agent result that the parent's requests show.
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

/**
 * A web root that starts the child `worker` and gives it a To-do. The
 * child's first step waits until `whileHeld` ends, then goes on.
 */
async function rootWithWorker(
  engine: Engine,
  whileHeld: (args: {
    childId: string;
    fixture: Awaited<ReturnType<typeof createEngineFixture>>;
  }) => Promise<void>,
  options: { flippable?: true } = {},
) {
  const fixture = await createEngineFixture({ engine, ...options });
  const held = heldReply(calls(listAgents));
  // The root's request after its To-do call waits too, so the To-do exists
  // before the stop. A stop before it would leave it open on each engine.
  const started = heldReply("Started.");
  fixture.model.replyIn(STOPPED_TEXT, "STOP-NOTED", ...SPARE_STEPS);
  fixture.model.replyIn(
    "TASK-STOPPED",
    held.step,
    "WORKER-DONE",
    ...SPARE_STEPS,
  );
  fixture.model.reply(
    calls(startAgent({ task: "TASK-STOPPED.", name: "worker" })),
    calls({
      name: "todos_updateTodos",
      arguments: { add: [{ title: "Check the deploy", assignee: "worker" }] },
    }),
    started.step,
    ...SPARE_STEPS,
  );
  let rootId = "";
  const ran = Promise.all([held.requested, started.requested]).then(
    async () => {
      const childId = JSON.parse(
        rootResults(fixture.model.agentPrompts(), 1)[0]!,
      ).conversation_id;
      await whileHeld({ childId, fixture });
      started.release();
      held.release();
    },
  );
  rootId = await fixture.webMessage({ text: PERSON_TEXT });
  await fixture.drain();
  await ran;
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
  const todos = (await (
    await fixture.webRequest(
      `/api/conversations/${encodeURIComponent(rootId)}/todos`,
      {},
    )
  ).json()) as { todos: Array<{ title: string; status: string }> };
  return { fixture, prompts: fixture.model.agentPrompts(), todos: todos.todos };
}

describe.each(ENGINES)(
  "child agent stops on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:stop-pending-child-never-runs", () => {
      it("never runs the task of a child stopped before its Turn starts", async () => {
        const fixture = await createEngineFixture({ engine });
        const spawn = heldReply(
          calls(startAgent({ task: "TASK-PENDING.", name: "pending" })),
        );
        const stopped = heldReply("Stopped it.");
        fixture.model.replyIn("TASK-PENDING", "CHILD-RAN", ...SPARE_STEPS);
        fixture.model.reply(
          spawn.step,
          calls(executeTool("stopAgent", resultChild)),
          stopped.step,
          ...SPARE_STEPS,
        );
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await spawn.requested;
        // No Turn starts while the root starts the child and stops it.
        await fixture.together(async () => {
          spawn.release();
          await stopped.requested;
        });
        stopped.release();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(JSON.parse(rootResults(prompts, 2)[0]!)).toEqual({
          conversation_id: JSON.parse(rootResults(prompts, 1)[0]!)
            .conversation_id,
          stopped: true,
        });
        expect(requestsWith(prompts, "TASK-PENDING")).toBe(0);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Stopped it."]);
      });
    });

    describe("agent-teams:person-stop-child-reports-stopped", () => {
      it("tells the parent once that a person stopped its running task", async () => {
        const { prompts } = await rootWithWorker(
          engine,
          async ({ childId, fixture }) => {
            // A retried stop reports nothing more.
            for (let attempt = 0; attempt < 2; attempt++) {
              await fixture.webRequest(
                `/api/conversations/${encodeURIComponent(childId)}/stop`,
                { method: "POST" },
              );
            }
          },
        );

        const results = agentResults(prompts);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatch(
          new RegExp(
            `^<agent-result [^>]*name="worker" source="child_agent" status="stopped"[^>]*>\\n[^]*\\n${STOPPED_TEXT}\\n</agent-result>$`,
          ),
        );
        expect(promptWith(prompts, "WORKER-DONE")).toBeUndefined();
      });

      it("tells the parent once that a person stopped an idle task's waiting Event", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn(STOPPED_TEXT, "STOP-NOTED", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-IDLE", "IDLE-REPLY", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-IDLE.", name: "idle" })),
          "Started.",
          ...SPARE_STEPS,
        );
        // A Slack root, so the person's timer Watch can reach the child.
        await fixture.mention({ text: PERSON_TEXT, ts: "root" });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        const childId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id;
        // The Event waits out its window, and the first stop's wake runs only
        // after the second stop, so the second stop still finds the Event.
        await fixture.timerFires({ conversationId: childId, intent: "CHECK" });
        await fixture.drain();
        await fixture.together(async () => {
          for (let attempt = 0; attempt < 2; attempt++) {
            await fixture.dashboardRequest(
              SLACK_PERSON_EMAIL,
              `/api/conversations/${encodeURIComponent(childId)}/stop`,
              { method: "POST" },
            );
            // Each dashboard stop takes its own stop time. `advanceTime`
            // would wait for the held wakes.
            installTestClock().set(Date.now() + 1000);
          }
        });
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        // The parent's last request holds every result that it got.
        const last = fixture.model.agentPrompts().at(-1)!;
        const stopped = messageTexts(last)
          .join("\n")
          .match(/status="stopped"/g);
        expect(stopped).toHaveLength(1);
      });
    });

    describe("agent-teams:child-stop-drops-todos", () => {
      it("drops the parent's open To-do of a child when its stopped result arrives", async () => {
        const { todos } = await rootWithWorker(
          engine,
          async ({ childId, fixture }) => {
            await fixture.webRequest(
              `/api/conversations/${encodeURIComponent(childId)}/stop`,
              { method: "POST" },
            );
          },
        );

        expect(todos).toEqual([
          expect.objectContaining({
            title: "Check the deploy",
            status: "dropped",
          }),
        ]);
      });
    });

    describe("agent-teams:child-stop-across-flip", () => {
      it("reports a person's stop that reaches the new engine to the parent once, and drops its To-do", async () => {
        const { prompts, todos } = await rootWithWorker(
          engine,
          async ({ childId, fixture }) => {
            fixture.flipEngine();
            await fixture.webRequest(
              `/api/conversations/${encodeURIComponent(childId)}/stop`,
              { method: "POST" },
            );
          },
          { flippable: true },
        );

        const results = agentResults(prompts);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatch(/status="stopped"/);
        expect(promptWith(prompts, "WORKER-DONE")).toBeUndefined();
        expect(todos).toEqual([
          expect.objectContaining({
            title: "Check the deploy",
            status: "dropped",
          }),
        ]);
      });

      it("drops an idle child's waiting reply when the stop comes after a flip", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        fixture.model.replyIn("TASK-QUICK", "QUICK-REPLY", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-QUICK.", name: "quick" })),
          "Started.",
          ...SPARE_STEPS,
        );
        await fixture.webMessage({ text: PERSON_TEXT });
        // The reply waits out the Event window in the old engine's input.
        await fixture.drain();
        const childId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id;

        fixture.flipEngine();
        await fixture.webRequest(
          `/api/conversations/${encodeURIComponent(childId)}/stop`,
          { method: "POST" },
        );
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(agentResults(fixture.model.agentPrompts())).toEqual([]);
      });
    });

    describe("agent-teams:message-ends-child-stop", () => {
      it("ends an idle child's stop when its parent sends it new work", async () => {
        const fixture = await createEngineFixture({ engine });
        // The root's thread routes first: its requests hold the child's texts.
        fixture.model.replyIn(
          "FOLLOW-UP",
          calls(messageAgent("idle", "MORE-IDLE")),
          "Sent.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("TIMER-CHECK", "Timer done.", ...SPARE_STEPS);
        fixture.model.replyIn("MORE-IDLE", "More done.", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-IDLE", "IDLE-REPLY", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-IDLE.", name: "idle" })),
          "Started.",
          ...SPARE_STEPS,
        );
        // A Slack root, so the person's timer Watch can reach the child.
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        const childId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id;
        await fixture.dashboardRequest(
          SLACK_PERSON_EMAIL,
          `/api/conversations/${encodeURIComponent(childId)}/stop`,
          { method: "POST" },
        );
        // The parent's message comes after the stop.
        installTestClock().set(Date.now() + 1000);
        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        // A stopped child would save the Event and start no Turn.
        await fixture.timerFires({
          conversationId: childId,
          intent: "TIMER-CHECK",
        });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(promptWith(prompts, "MORE-IDLE")).toBeDefined();
        expect(promptWith(prompts, "TIMER-CHECK")).toBeDefined();
      });
    });

    describe("agent-teams:stop-drops-unread-replies", () => {
      it("drops an idle child's waiting reply when a person stops it", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("TASK-QUICK", "QUICK-REPLY", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-QUICK.", name: "quick" })),
          "Started.",
          ...SPARE_STEPS,
        );
        await fixture.webMessage({ text: PERSON_TEXT });
        // The reply waits out the Event window in the parent's input.
        await fixture.drain();
        const childId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id;
        await fixture.webRequest(
          `/api/conversations/${encodeURIComponent(childId)}/stop`,
          { method: "POST" },
        );
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(promptWith(prompts, "TASK-QUICK")).toBeDefined();
        // The child was idle, so its stop reports nothing either.
        expect(agentResults(prompts)).toEqual([]);
      });
    });
  },
);
