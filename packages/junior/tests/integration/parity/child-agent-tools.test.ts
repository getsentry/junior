// The To-do, Watch, and Inbox tools of a parent and its child agents, on
// each engine.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  callEach,
  calls,
  disabledResults,
  executeTool,
  listAgents,
  promptWith,
  resultsIn,
  rootPrompts,
  rootResults,
  startAgent,
  toolResults,
} from "../../fixtures/agent-teams";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const updateTodos = (args: Parameters<typeof calls>[0]["arguments"]) =>
  calls({ name: "todos_updateTodos", arguments: args });

async function todosOf(fixture: Fixture, conversationId: string) {
  const body = (await (
    await fixture.webRequest(
      `/api/conversations/${encodeURIComponent(conversationId)}/todos`,
      {},
    )
  ).json()) as {
    todos: Array<{
      title: string;
      status: string;
      changedBy: string;
      assignee: { kind: string; name?: string };
    }>;
  };
  return body.todos;
}

/**
 * A web root that starts the child `worker` and gives it a To-do, then
 * tries two To-do changes that fail. The child waits until the To-do exists,
 * lists its agents, closes the To-do, then tries to rename it.
 */
async function workerWithTodo(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const held = heldReply(calls(listAgents));
  const started = heldReply("Started.");
  fixture.model.replyIn(
    "TASK-TODOS",
    held.step,
    updateTodos(() => ({ update: [{ id: "TODO-1", status: "done" }] })),
    updateTodos({ update: [{ id: "TODO-1", title: "Renamed" }] }),
    "WORKER-DONE",
    ...SPARE_STEPS,
  );
  fixture.model.reply(
    calls(startAgent({ task: "TASK-TODOS.", name: "worker" })),
    updateTodos({ add: [{ title: "Check the deploy", assignee: "worker" }] }),
    updateTodos({ add: [{ title: "Unknown", assignee: "nobody-at-all" }] }),
    updateTodos({
      update: [
        { id: "TODO-1", status: "in_progress" },
        { id: "TODO-1", title: "Twice" },
      ],
    }),
    started.step,
    ...SPARE_STEPS,
  );
  const ran = Promise.all([held.requested, started.requested]).then(() => {
    started.release();
    held.release();
  });
  const rootId = await fixture.webMessage({ text: PERSON_TEXT });
  await fixture.drain();
  await ran;
  await fixture.drain();
  const prompts = fixture.model.agentPrompts();
  return {
    prompts,
    childResults: resultsIn(prompts, "TASK-TODOS"),
    todos: await todosOf(fixture, rootId),
  };
}

describe.each(ENGINES)(
  "child agent tools on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:todo-assign-child", () => {
      it("assigns a To-do to a child by name and refuses an unknown assignee", async () => {
        const { prompts, todos } = await workerWithTodo(engine);

        expect(JSON.parse(rootResults(prompts, 2)[0]!)).toEqual({
          todos: [
            {
              id: "TODO-1",
              title: "Check the deploy",
              status: "open",
              assignee: "worker",
            },
          ],
        });
        expect(rootResults(prompts, 3)).toEqual([
          'Unknown assignee "nobody-at-all". Use self, the name or conversation_id of a child agent from listAgents, or the email or mention of one person.',
        ]);
        expect(todos).toEqual([
          expect.objectContaining({
            title: "Check the deploy",
            assignee: expect.objectContaining({
              kind: "agent",
              name: "worker",
            }),
          }),
        ]);
      });
    });

    describe("product-features:todos-tool-input-refusals", () => {
      it("refuses an unknown assignee and an id changed twice in one call", async () => {
        const { prompts, todos } = await workerWithTodo(engine);

        expect(rootResults(prompts, 3)[0]).toMatch(/^Unknown assignee/);
        expect(rootResults(prompts, 4)).toEqual([
          "Change each To-do once per call: an id is in more than one update or remove.",
        ]);
        expect(todos.map((todo) => todo.title)).toEqual(["Check the deploy"]);
      });
    });

    describe("agent-teams:listagents-parent-todos", () => {
      it("shows a child its parent's open To-do as assigned to self", async () => {
        const { childResults } = await workerWithTodo(engine);

        const parent = JSON.parse(childResults[0]!).agents.find(
          (agent: { relation: string }) => agent.relation === "parent",
        );
        expect(parent.todos).toEqual([
          {
            id: "TODO-1",
            title: "Check the deploy",
            status: "open",
            assignee: "self",
          },
        ]);
      });
    });

    describe("agent-teams:child-closes-parent-todo", () => {
      it("lets a child close its parent's To-do and refuses any other change", async () => {
        const { childResults, todos } = await workerWithTodo(engine);

        expect(JSON.parse(childResults[1]!)).toEqual({
          todos: [
            {
              id: "TODO-1",
              title: "Check the deploy",
              status: "done",
              assignee: "self",
            },
          ],
        });
        expect(childResults[2]).toBe(
          "TODO-1 is a To-do of your parent. Set only its status, to done or dropped.",
        );
        expect(todos).toEqual([
          expect.objectContaining({
            title: "Check the deploy",
            status: "done",
            changedBy: "worker",
          }),
        ]);
      });
    });

    describe("agent-teams:archive-closes-child-todos", () => {
      it("closes the parent's open To-do of a child that a person archives", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("TASK-ARCHIVE", "WORKER-DONE", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-ARCHIVE.", name: "worker" })),
          updateTodos({
            add: [{ title: "Before the archive", assignee: "worker" }],
          }),
          "Started.",
          ...SPARE_STEPS,
        );
        const rootId = await fixture.webMessage({ text: PERSON_TEXT });
        await fixture.drain();
        const childId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id;
        expect(await todosOf(fixture, rootId)).toEqual([
          expect.objectContaining({ status: "open" }),
        ]);
        const child = `/api/conversations/${encodeURIComponent(childId)}`;
        const { lastSeenAt } = await (
          await fixture.webRequest(child, {})
        ).json();
        await fixture.webRequest("/api/conversations/archive", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            conversations: [{ conversationId: childId, lastSeenAt }],
          }),
        });
        fixture.model.replyIn(
          "ADD-AFTER",
          updateTodos({
            add: [{ title: "After the archive", assignee: childId }],
          }),
          "Added.",
          ...SPARE_STEPS,
        );
        await fixture.webMessage({ conversationId: rootId, text: "ADD-AFTER" });
        await fixture.drain();

        // Newest first.
        expect(await todosOf(fixture, rootId)).toEqual([
          expect.objectContaining({
            title: "After the archive",
            status: "open",
          }),
          expect.objectContaining({
            title: "Before the archive",
            status: "done",
            changedBy: "worker",
          }),
        ]);
      });
    });

    describe("agent-teams:child-own-timer", () => {
      it("wakes the child, not its parent, when the child's timer fires", async () => {
        const { fixture } = await childWithTimer(engine);
        await fixture.advanceTime(1);
        await fixture.heartbeat();
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const woke = fixture.model
          .agentPrompts()
          .filter((prompt) =>
            messageTexts(prompt).some((text) =>
              /<task about="Timer" event="timer\.fired">\n<instructions>CHILD-CHECK</.test(
                text,
              ),
            ),
          );
        expect(woke).toHaveLength(1);
        expect(promptWith(woke, "TASK-TIMER")).toBeDefined();
        expect(rootPrompts(woke)).toEqual([]);
      });
    });

    describe("agent-teams:parent-owns-child-watches", () => {
      it("lists a child's Watch to its parent and lets the parent stop it", async () => {
        const { fixture, rootId } = await childWithTimer(engine);
        fixture.model.replyIn(
          "STOP-WATCH",
          calls(executeTool("listWatches", () => ({}))),
          calls(
            executeTool("stopWatchingResources", (prompt) => ({
              id: JSON.parse(toolResults(prompt)[0]!).subscriptions[0].id,
            })),
          ),
          calls(executeTool("listWatches", () => ({}))),
          "Stopped.",
          ...SPARE_STEPS,
        );
        await fixture.webMessage({
          conversationId: rootId,
          text: "STOP-WATCH",
        });
        await fixture.drain();

        const [listed, stopped, after] = resultsIn(
          fixture.model.agentPrompts(),
          "STOP-WATCH",
        ).map((text) => JSON.parse(text));
        expect(listed.subscriptions).toEqual([
          expect.objectContaining({
            intent: "CHILD-CHECK",
            child_agent: expect.objectContaining({ name: "timer" }),
          }),
        ]);
        expect(stopped).toMatchObject({
          stopped_ids: [listed.subscriptions[0].id],
        });
        expect(after.subscriptions).toEqual([]);
      });
    });

    describe("product-features:inbox-child-agent-cannot-use-inbox", () => {
      it("disables the Inbox tools in a child's Turn and names reportBlocked", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn(
          "TASK-INBOX",
          callEach(
            ["askUserQuestion"],
            ["searchInboxItems", "updateInboxItem"],
          ),
          "CHILD-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.reply(
          calls(startAgent({ task: "TASK-INBOX." })),
          "Started.",
          ...SPARE_STEPS,
        );
        await fixture.webMessage({ text: PERSON_TEXT });
        await fixture.drain();

        const refused = fixture.model
          .agentPrompts()
          .filter(
            (prompt) =>
              promptWith([prompt], "TASK-INBOX") &&
              !promptWith([prompt], PERSON_TEXT),
          )
          .map(disabledResults);
        const reason =
          "A child agent cannot use the Inbox. Use reportBlocked to tell the parent agent what needs a person.";
        expect(refused).toContainEqual({
          askUserQuestion: reason,
          searchInboxItems: reason,
          updateInboxItem: reason,
        });
      });
    });
  },
);

/** A web root whose child `timer` sets a timer that is due a moment later. */
async function childWithTimer(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.replyIn(
    "TASK-TIMER",
    calls({
      name: "watchTimer",
      arguments: { after_ms: 1, intent: "CHILD-CHECK" },
    }),
    "Timer set.",
    "CHILD-WOKE",
    ...SPARE_STEPS,
  );
  fixture.model.reply(
    calls(startAgent({ task: "TASK-TIMER.", name: "timer" })),
    "Started.",
    ...SPARE_STEPS,
  );
  const rootId = await fixture.webMessage({ text: PERSON_TEXT });
  await fixture.drain();
  return { fixture, rootId };
}
