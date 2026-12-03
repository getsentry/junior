// What a parent of a child agent gets when the child stops: the `stopped`
// result of a person's stop, the To-dos it drops, and the child's unread
// replies that the stop drops, on each engine.
import { describe, expect, it } from "vitest";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  listAgents,
  promptWith,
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
) {
  const fixture = await createEngineFixture({ engine });
  const held = heldReply(calls(listAgents));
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
    "Started.",
    ...SPARE_STEPS,
  );
  let rootId = "";
  const ran = held.requested.then(async () => {
    const childId = JSON.parse(
      rootResults(fixture.model.agentPrompts(), 1)[0]!,
    ).conversation_id;
    await whileHeld({ childId, fixture });
    held.release();
  });
  rootId = await fixture.webMessage({ text: PERSON_TEXT });
  await fixture.drain();
  await ran;
  await fixture.drain();
  await fixture.advanceTime(EVENT_WAIT_MS / 1000);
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
        await fixture.advanceTime(EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(promptWith(prompts, "TASK-QUICK")).toBeDefined();
        // The child was idle, so its stop reports nothing either.
        expect(agentResults(prompts)).toEqual([]);
      });
    });
  },
);
