// A person's stop of a tree of child agents, a grandchild's message that
// the stop skipped, and a parent's input to a Thread while a person's Turn
// runs or waits for sign-in there, on each engine.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { installTestClock } from "@sentry/junior-testing/clock";
import { describe, expect, it, vi } from "vitest";
import { conversationPendingMessagesReportSchema } from "@/api/schema/conversation-pending-messages";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  listAgents,
  messageAgent,
  promptWith,
  requestsWith,
  resultsIn,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { coreGap } from "../../fixtures/engine-cases";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

// An MCP provider that each person signs in to.
const budgetPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      allowedTools: ["budget-echo"],
    },
  },
});

const conversationPath = (id: string) =>
  `/api/conversations/${encodeURIComponent(id)}`;

const settle = async (fixture: Fixture) => {
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
};

async function status(fixture: Fixture, conversationId: string) {
  const response = await fixture.webRequest(
    conversationPath(conversationId),
    {},
  );
  return ((await response.json()) as { status: unknown }).status;
}

// The text of a request's current instruction, its last message.
const instruction = (prompt: AgentPrompt) => messageTexts(prompt).at(-1) ?? "";

/**
 * A web root that starts the Thread `helper`, whose task ends. The root's
 * Turn for "FOLLOW-UP" sends the Thread "PARENT-MORE". `scriptPerson` adds
 * the Thread's steps for a person's message.
 */
async function rootWithThread(fixture: Fixture, scriptPerson: () => void) {
  // Earlier routes win, and later requests of a Thread hold its earlier
  // texts.
  fixture.model.replyIn(
    "FOLLOW-UP",
    calls(messageAgent("helper", "PARENT-MORE")),
    "Sent.",
    ...SPARE_STEPS,
  );
  fixture.model.replyIn("PARENT-MORE", "PARENT-ANSWER", ...SPARE_STEPS);
  scriptPerson();
  fixture.model.replyIn("TASK-HELPER", "Helper done.", ...SPARE_STEPS);
  fixture.model.reply(
    calls(
      startAgent({
        task: "TASK-HELPER.",
        name: "helper",
        title: "Helper",
        kind: "thread",
      }),
    ),
    "Started.",
    ...SPARE_STEPS,
  );
  const rootId = await fixture.webMessage({ text: PERSON_TEXT });
  await settle(fixture);
  const threadId = JSON.parse(rootResults(fixture.model.agentPrompts(), 1)[0]!)
    .conversation_id as string;
  return { rootId, threadId };
}

describe.each(ENGINES)(
  "child agent stop trees on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("turn-lifecycle:tree-stop", () => {
      it("stops each running child agent below a root that a person stops", async () => {
        const fixture = await createEngineFixture({ engine });
        // Each held step calls a tool, so a Turn that goes on asks again.
        const child = heldReply(calls(listAgents));
        const grandchild = heldReply(calls(listAgents));
        fixture.model.replyIn(
          "TASK-TREE-CHILD",
          calls(startAgent({ task: "TASK-TREE-GRANDCHILD." })),
          child.step,
          "CHILD-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "TASK-TREE-GRANDCHILD",
          grandchild.step,
          "GRANDCHILD-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.reply(
          calls(startAgent({ task: "TASK-TREE-CHILD." })),
          "Started.",
          ...SPARE_STEPS,
        );
        const rootId = await fixture.webMessage({ text: PERSON_TEXT });
        const stopped = Promise.all([
          child.requested,
          grandchild.requested,
        ]).then(async () => {
          await fixture.webRequest(`${conversationPath(rootId)}/stop`, {
            method: "POST",
          });
          child.release();
          grandchild.release();
        });
        await fixture.drain();
        await stopped;
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        const childId = JSON.parse(rootResults(prompts, 1)[0]!)
          .conversation_id as string;
        const grandchildId = JSON.parse(
          resultsIn(prompts, "TASK-TREE-CHILD")[0]!,
        ).conversation_id as string;
        // Neither stopped Turn takes another step.
        expect(requestsWith(prompts, "TASK-TREE-CHILD")).toBe(2);
        expect(requestsWith(prompts, "TASK-TREE-GRANDCHILD")).toBe(1);
        expect(promptWith(prompts, "CHILD-DONE")).toBeUndefined();
        expect(promptWith(prompts, "GRANDCHILD-DONE")).toBeUndefined();
        expect(await status(fixture, childId)).toBe("stopped");
        expect(await status(fixture, grandchildId)).toBe("stopped");
      });
    });

    describe("agent-teams:person-and-parent-input-separate", () => {
      it("runs a parent's message to a Thread after the person's running Turn, in a Turn of its own", async () => {
        const fixture = await createEngineFixture({ engine });
        const person = heldReply(calls(listAgents));
        const { rootId, threadId } = await rootWithThread(fixture, () =>
          fixture.model.replyIn(
            "PERSON-ASKS",
            person.step,
            "PERSON-ANSWER",
            ...SPARE_STEPS,
          ),
        );

        await fixture.webMessage({
          text: "PERSON-ASKS",
          conversationId: threadId,
        });
        const sent = person.requested.then(async () => {
          // The parent's message reaches the Thread while the person's Turn
          // waits at its model request.
          await fixture.settleNewWork(() =>
            fixture.webMessage({ text: "FOLLOW-UP", conversationId: rootId }),
          );
          person.release();
        });
        await fixture.drain();
        await sent;
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        const personTurn = prompts.filter((prompt) =>
          promptWith([prompt], "PERSON-ASKS"),
        );
        const parentTurn = prompts.findIndex((prompt) =>
          instruction(prompt).includes("PARENT-MORE"),
        );
        // The person's Turn ends without the parent's message.
        expect(
          personTurn.filter((prompt) => !promptWith([prompt], "PARENT-MORE")),
        ).toHaveLength(2);
        expect(promptWith(prompts, "PERSON-ANSWER")).toBeDefined();
        // Then the parent's message starts its own Turn.
        expect(parentTurn).toBeGreaterThan(prompts.indexOf(personTurn[1]!));
        expect(instruction(prompts[parentTurn]!)).not.toContain("PERSON-ASKS");
      });

      // Core runs the parent's input in a new Turn and leaves the person's
      // Turn waiting for the sign-in.
      it(
        "ends a person's sign-in pause in a Thread when the parent's message arrives",
        coreGap(engine),
        async () => {
          vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
          const fixture = await createEngineFixture({
            engine,
            plugins: [budgetPlugin],
          });
          const { rootId, threadId } = await rootWithThread(fixture, () =>
            fixture.model.replyIn(
              "SIGN-IN-ASK",
              calls({
                name: "searchMcpTools",
                arguments: {
                  provider: EVAL_MCP_AUTH_PROVIDER,
                  intent: "look up the budget",
                },
              }),
              ...SPARE_STEPS,
            ),
          );
          const authorization = async () =>
            conversationPendingMessagesReportSchema.parse(
              await (
                await fixture.webRequest(
                  `${conversationPath(threadId)}/pending-messages`,
                  {},
                )
              ).json(),
            ).authorization;
          await fixture.webMessage({
            text: "/eval-auth SIGN-IN-ASK",
            conversationId: threadId,
          });
          await settle(fixture);
          const paused = await authorization();

          await fixture.webMessage({
            text: "FOLLOW-UP",
            conversationId: rootId,
          });
          await settle(fixture);

          expect(paused).toBeTruthy();
          expect(await authorization()).toBeFalsy();
          const parentTurn = fixture.model
            .agentPrompts()
            .find((prompt) => instruction(prompt).includes("PARENT-MORE"));
          expect(parentTurn && instruction(parentTurn)).not.toContain(
            "SIGN-IN-ASK",
          );
        },
      );
    });

    describe("agent-teams:stop-grandchild-rerun-gap", () => {
      it("does not run a grandchild's message that a tree stop skipped once new work ends the stop", async () => {
        const fixture = await createEngineFixture({ engine });
        const helper = heldReply(calls(listAgents));
        const leadSends = heldReply(
          calls(messageAgent("helper", "SKIPPED-HELPER")),
        );
        const leadSent = heldReply("Lead done.");
        // Earlier routes win, and later requests of a Conversation hold its
        // earlier texts.
        fixture.model.replyIn("NEWER-HELPER", "Newer done.", ...SPARE_STEPS);
        fixture.model.replyIn(
          "MORE-LEAD",
          calls(messageAgent("helper", "NEWER-HELPER")),
          "Lead sent more.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "RESUME",
          calls(messageAgent("lead", "MORE-LEAD")),
          "Resumed.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("SKIPPED-HELPER", "Skipped ran.", ...SPARE_STEPS);
        fixture.model.replyIn(
          "TASK-HELPER",
          helper.step,
          "Helper done.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "TASK-LEAD",
          calls(startAgent({ task: "TASK-HELPER.", name: "helper" })),
          leadSends.step,
          leadSent.step,
          ...SPARE_STEPS,
        );
        fixture.model.reply(
          calls(startAgent({ task: "TASK-LEAD.", name: "lead" })),
          "Started.",
          ...SPARE_STEPS,
        );
        const rootId = await fixture.webMessage({ text: PERSON_TEXT });
        // The lead's message waits while the helper's Turn runs, and the
        // person stops the tree before that Turn ends.
        const stopped = Promise.all([
          helper.requested,
          leadSends.requested,
        ]).then(async () => {
          leadSends.release();
          await leadSent.requested;
          await fixture.webRequest(`${conversationPath(rootId)}/stop`, {
            method: "POST",
          });
          helper.release();
          leadSent.release();
        });
        await fixture.drain();
        await stopped;
        await settle(fixture);
        const skippedBefore = requestsWith(
          fixture.model.agentPrompts(),
          "SKIPPED-HELPER",
        );

        installTestClock().set(Date.now() + 1000);
        await fixture.webMessage({ text: "RESUME", conversationId: rootId });
        await settle(fixture);
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        // The lead's message waited behind the helper's Turn, and its newer
        // message ends the helper's stop.
        expect(
          resultsIn(prompts, "TASK-LEAD").map((result) => JSON.parse(result)),
        ).toEqual([
          expect.not.objectContaining({ delivery: expect.anything() }),
          expect.objectContaining({ delivery: "queued" }),
          expect.objectContaining({ delivery: "started" }),
        ]);
        expect(skippedBefore).toBe(0);
        expect(requestsWith(prompts, "NEWER-HELPER")).toBe(1);
        // The message that the stop skipped never runs, also with the newer
        // one.
        expect(requestsWith(prompts, "SKIPPED-HELPER")).toBe(0);
      });
    });
  },
);
