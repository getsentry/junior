// todos_updateTodos and the Inbox item of a person's To-do, on each engine.
import { describe, expect, it } from "vitest";
import { inboxItemListSchema } from "@/inbox/schema";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  OTHER_WEB_VIEWER_EMAIL,
  type Engine,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const updateTodos = (args: Record<string, unknown>): AgentStep => ({
  text: "",
  toolCalls: [{ name: "todos_updateTodos", arguments: args }],
});

function firstResult(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return (
    block && { content: String(block["content"]), isError: block["is_error"] }
  );
}

const todos = (value: Array<Record<string, string>>) => ({
  content: JSON.stringify({ todos: value }),
  isError: false,
});

/** The open To-do items in a viewer's Inbox. */
async function todoItems(fixture: Fixture, viewerEmail?: string) {
  const response = await fixture.webRequest(
    "/api/inbox-items",
    { method: "GET" },
    viewerEmail,
  );
  return inboxItemListSchema
    .parse(await response.json())
    .items.filter((item) => item.subject?.kind === "todo")
    .map(({ title, kind, visibility, status, assignees }) => ({
      title,
      kind,
      visibility,
      status,
      assignees: assignees.map(({ email }) => email),
    }));
}

/**
 * A web Turn adds a To-do for itself and one for another person; the next
 * Turn closes the first and drops the second.
 */
async function scenario(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(
    updateTodos({
      add: [
        { title: "Ship the fix" },
        { title: "Review the PR", assignee: OTHER_WEB_VIEWER_EMAIL },
      ],
    }),
    "Added.",
    updateTodos({ update: [{ id: "TODO-1", status: "done" }] }),
    updateTodos({ update: [{ id: "TODO-3", status: "dropped" }] }),
    "Updated.",
  );
  // The other person signs in once, so they have a User.
  await todoItems(fixture, OTHER_WEB_VIEWER_EMAIL);
  const threadId = await fixture.webMessage({ text: "track this" });
  await fixture.drain();
  const afterAdd = {
    mine: await todoItems(fixture),
    theirs: await todoItems(fixture, OTHER_WEB_VIEWER_EMAIL),
  };
  await fixture.webMessage({ text: "update them", conversationId: threadId });
  await fixture.drain();
  return {
    afterAdd,
    afterDrop: await todoItems(fixture, OTHER_WEB_VIEWER_EMAIL),
    results: fixture.model.agentPrompts().map(firstResult),
  };
}

/** The To-do lines of the Turn context in a request's latest input. */
function contextTodoLines(prompt: AgentPrompt) {
  // Only the messages after the last answer belong to this Turn.
  const turnStart =
    prompt.messages.map(({ role }) => role).lastIndexOf("assistant") + 1;
  return messageTexts({ ...prompt, messages: prompt.messages.slice(turnStart) })
    .filter((text) => text.includes("<runtime-turn-context>"))
    .join("\n")
    .split("\n")
    .filter((line) => line.includes("TODO-") || line.includes("To-do version"));
}

const todo = (id: string, title: string, status: string, assignee: string) => ({
  id,
  title,
  status,
  assignee,
});
const REVIEW_ITEM = {
  title: "Review the PR",
  kind: "action",
  visibility: "private",
  status: "open",
  assignees: [OTHER_WEB_VIEWER_EMAIL],
};

describe.each(ENGINES)("To-dos tool on %s", { timeout: 60_000 }, (engine) => {
  describe("product-features:todos-update-tool-keeps-assignees", () => {
    it("keeps each To-do's assignee across Turns", async () => {
      const { results } = await scenario(engine);

      expect(results.slice(1)).toEqual([
        todos([
          todo("TODO-1", "Ship the fix", "open", "self"),
          todo("TODO-3", "Review the PR", "open", OTHER_WEB_VIEWER_EMAIL),
        ]),
        undefined,
        todos([todo("TODO-1", "Ship the fix", "done", "self")]),
        todos([
          todo("TODO-3", "Review the PR", "dropped", OTHER_WEB_VIEWER_EMAIL),
        ]),
      ]);
    });
  });

  describe("product-features:todos-person-gets-todo-item", () => {
    it("gives only the assigned person a private To-do item", async () => {
      const { afterAdd } = await scenario(engine);

      expect(afterAdd).toEqual({ mine: [], theirs: [REVIEW_ITEM] });
    });
  });

  describe("model-prompt:todo-changes-in-prompt", () => {
    it("shows a person's To-do change once, in the agent's next Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        updateTodos({
          add: [{ title: "Review the PR", assignee: OTHER_WEB_VIEWER_EMAIL }],
        }),
        "Added.",
        "Seen.",
        "Again.",
      );
      await todoItems(fixture, OTHER_WEB_VIEWER_EMAIL);
      const threadId = await fixture.webMessage({ text: "track this" });
      await fixture.drain();
      const listed = await fixture.webRequest(
        "/api/inbox-items",
        { method: "GET" },
        OTHER_WEB_VIEWER_EMAIL,
      );
      const [item] = inboxItemListSchema.parse(await listed.json()).items;
      await fixture.webRequest(
        `/api/inbox-items/${item!.id}/actions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "done" }),
        },
        OTHER_WEB_VIEWER_EMAIL,
      );
      for (const text of ["what changed", "anything else"]) {
        await fixture.webMessage({ text, conversationId: threadId });
        await fixture.drain();
      }

      const deltas = fixture.model
        .agentPrompts()
        .slice(2)
        .map((prompt) => contextTodoLines(prompt));
      expect(deltas).toEqual([
        [
          expect.stringMatching(
            /^To-do version \d+\. Others changed these To-dos since you last saw them\./,
          ),
          `- TODO-1 (done, assignee ${OTHER_WEB_VIEWER_EMAIL}, changed by ${OTHER_WEB_VIEWER_EMAIL}): Review the PR`,
        ],
        [],
      ]);
    });
  });

  describe("product-features:todos-delta-in-next-turn", () => {
    it("shows the open To-dos again once history has not shown them for a while", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        updateTodos({ add: [{ title: "Ship the fix" }] }),
        "Added.",
        "One.",
        "Two.",
        "Three.",
        "Four.",
      );
      const threadId = await fixture.webMessage({ text: "track this" });
      await fixture.drain();
      for (const text of ["one", "two", "three", "four"]) {
        await fixture.webMessage({ text, conversationId: threadId });
        await fixture.drain();
      }

      expect(
        fixture.model
          .agentPrompts()
          .slice(2)
          .map((prompt) => contextTodoLines(prompt)),
      ).toEqual([
        [],
        [],
        [],
        [
          "To-do version 2. These To-dos are still open. Close each one whose work ended.",
          "- TODO-1 (open, assignee self): Ship the fix",
        ],
      ]);
    });
  });

  describe("product-features:todos-item-follows-agent-changes", () => {
    it("closes the person's item when the agent drops their To-do", async () => {
      const { afterAdd, afterDrop } = await scenario(engine);

      expect({ before: afterAdd.theirs, after: afterDrop }).toEqual({
        before: [REVIEW_ITEM],
        after: [],
      });
    });
  });
});
