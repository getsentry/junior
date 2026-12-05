// What stops and a person's input do to child agents: a stop of a pending,
// running, or idle child, an archive, and a person's message in a Thread or
// a Task, on each engine.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  listAgents,
  promptWith,
  requestsWith,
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

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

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

/**
 * A web root whose first step starts one child with `spawn`'s arguments,
 * after `setup` scripts the child's steps.
 */
async function webRootWithChild(
  engine: Engine,
  spawn: Record<string, unknown>,
  setup: (fixture: Fixture) => void,
) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(calls(startAgent(spawn)), "Started.", ...SPARE_STEPS);
  setup(fixture);
  await fixture.webMessage({ text: PERSON_TEXT });
  return { fixture };
}

const childOf = (fixture: Fixture) =>
  JSON.parse(rootResults(fixture.model.agentPrompts(), 1)[0]!)
    .conversation_id as string;

const stop = async (fixture: Fixture, conversationId: string) =>
  await fixture.webRequest(
    `/api/conversations/${encodeURIComponent(conversationId)}/stop`,
    { method: "POST" },
  );

const settle = async (fixture: Fixture) => {
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
};

describe.each(ENGINES)(
  "child agent stops and Threads on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:stop-running-child-next-step", () => {
      it("ends a running child's Turn at its next step after a person's stop", async () => {
        const held = heldReply(calls(listAgents));
        const { fixture } = await webRootWithChild(
          engine,
          { task: "TASK-RUNNING." },
          (fixture) =>
            fixture.model.replyIn(
              "TASK-RUNNING",
              held.step,
              "RUNNING-DONE",
              ...SPARE_STEPS,
            ),
        );
        const stopped = held.requested.then(async () => {
          await stop(fixture, childOf(fixture));
          held.release();
        });

        await fixture.drain();
        await stopped;
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(requestsWith(prompts, "TASK-RUNNING")).toBe(1);
        expect(promptWith(prompts, "RUNNING-DONE")).toBeUndefined();
      });
    });

    describe("agent-teams:person-stop-idle-child-quiet", () => {
      it("sends the parent nothing when a person stops an idle child", async () => {
        const { fixture } = await webRootWithChild(
          engine,
          { task: "TASK-IDLE." },
          (fixture) =>
            fixture.model.replyIn("TASK-IDLE", "IDLE-DONE", ...SPARE_STEPS),
        );
        await settle(fixture);

        await stop(fixture, childOf(fixture));
        await settle(fixture);

        expect(agentResults(fixture.model.agentPrompts())).toEqual([
          expect.stringMatching(/status="done"[^]*IDLE-DONE/),
        ]);
      });
    });

    describe("agent-teams:person-input-ends-thread-stop", () => {
      it("runs a person's message in a stopped Thread", async () => {
        const { fixture } = await webRootWithChild(
          engine,
          { task: "TASK-THREAD.", title: "Thread", kind: "thread" },
          (fixture) => {
            fixture.model.replyIn(
              "PERSON-IN-THREAD",
              "THREAD-ANSWER",
              ...SPARE_STEPS,
            );
            fixture.model.replyIn(
              "TASK-THREAD",
              "Thread done.",
              ...SPARE_STEPS,
            );
          },
        );
        await settle(fixture);
        const threadId = childOf(fixture);
        await stop(fixture, threadId);
        await settle(fixture);

        await fixture.webMessage({
          text: "PERSON-IN-THREAD",
          conversationId: threadId,
        });
        await settle(fixture);

        expect(
          promptWith(fixture.model.agentPrompts(), "PERSON-IN-THREAD"),
        ).toBeDefined();
      });
    });

    describe("agent-teams:person-turn-in-thread", () => {
      it("answers a person in a Thread, and reports the Turn to the parent", async () => {
        const { fixture } = await webRootWithChild(
          engine,
          { task: "TASK-ASKED.", title: "Asked", kind: "thread" },
          (fixture) => {
            fixture.model.replyIn(
              "PERSON-ASKS",
              "PERSON-ANSWER",
              ...SPARE_STEPS,
            );
            fixture.model.replyIn("TASK-ASKED", "Asked done.", ...SPARE_STEPS);
          },
        );
        await settle(fixture);
        const threadId = childOf(fixture);

        await fixture.webMessage({
          text: "PERSON-ASKS",
          conversationId: threadId,
        });
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        const asked = messageTexts(promptWith(prompts, "PERSON-ASKS")!);
        expect(asked.at(-1)).toMatch(
          /^<current-instruction [^>]*>\nPERSON-ASKS\n<\/current-instruction>$/,
        );
        expect(JSON.stringify(await fixture.events(threadId))).toContain(
          "PERSON-ANSWER",
        );
        expect(agentResults(prompts).at(-1)).toMatch(
          /status="done"[^]*PERSON-ANSWER/,
        );
      });
    });

    describe("agent-teams:task-rejects-person-input", () => {
      it("refuses a person's message to a Task, and runs no Turn", async () => {
        const { fixture } = await webRootWithChild(
          engine,
          { task: "TASK-PRIVATE." },
          (fixture) =>
            fixture.model.replyIn(
              "TASK-PRIVATE",
              "Private done.",
              ...SPARE_STEPS,
            ),
        );
        await settle(fixture);

        await expect(
          fixture.webMessage({
            text: "PERSON-IN-TASK",
            conversationId: childOf(fixture),
          }),
        ).rejects.toThrow("Conversation does not accept web messages.");
        await settle(fixture);

        expect(
          promptWith(fixture.model.agentPrompts(), "PERSON-IN-TASK"),
        ).toBeUndefined();
      });
    });

    describe("agent-teams:dashboard-archive-stops-work", () => {
      it("stops a running child that a person archives", async () => {
        const held = heldReply(calls(listAgents));
        const { fixture } = await webRootWithChild(
          engine,
          { task: "TASK-ARCHIVED." },
          (fixture) =>
            fixture.model.replyIn(
              "TASK-ARCHIVED",
              held.step,
              "ARCHIVED-DONE",
              ...SPARE_STEPS,
            ),
        );
        const archived = held.requested.then(async () => {
          // The child's archive stops its running Turn.
          const { lastSeenAt } = await (
            await fixture.webRequest(
              `/api/conversations/${encodeURIComponent(childOf(fixture))}`,
              {},
            )
          ).json();
          await fixture.webRequest(
            `/api/conversations/${encodeURIComponent(childOf(fixture))}/archive`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ lastSeenAt }),
            },
          );
          held.release();
        });

        await fixture.drain();
        await archived;
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(requestsWith(prompts, "TASK-ARCHIVED")).toBe(1);
        expect(promptWith(prompts, "ARCHIVED-DONE")).toBeUndefined();
      });
    });
  },
);
