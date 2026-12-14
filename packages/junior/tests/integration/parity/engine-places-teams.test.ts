// Child agents, Threads and agent messages where a Slack channel or a Space
// sets `turn.engine` to the engine that the install does not run. A child
// runs on its root's engine, and an agent message runs on its target's.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  listAgents,
  messageAgent,
  promptWith,
  requestsWith,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  mentionIn,
  OTHER_CHANNEL_ID,
  otherEngine,
  setChannelEngine,
  setSpaceEngine,
  turnEngines,
} from "../../fixtures/engine-places";
import { spaceSchema } from "@/spaces/schema/space";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();
const NEXT_TS = "1712345.000300";
const STOP_TS = "1712345.000400";
const OTHER_TS = "1712345.000500";

const settle = async (fixture: Fixture) => {
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
};

/** The Conversation id of the child that a root step's first result names. */
const childOf = (fixture: Fixture, step: number) =>
  JSON.parse(rootResults(fixture.model.agentPrompts(), step)[0]!)
    .conversation_id as string;

describe.each(ENGINES)(
  "agent teams in a %s install with a place on the other engine",
  { timeout: 90_000 },
  (engine) => {
    const other = otherEngine(engine);

    describe("agent-teams:child-on-root-engine", () => {
      it("runs a child of a root in a channel on the other engine there, and its result reaches the root", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        fixture.model.replyIn("TASK-CHILD", "CHILD-DONE", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-CHILD." })),
          "Started.",
          ...SPARE_STEPS,
        );

        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(
          promptWith(prompts, "CHILD-DONE\n</agent-result>"),
        ).toBeDefined();
        const rootEngines = await turnEngines(
          testApp(),
          fixture.conversationId(THREAD_TS),
        );
        expect(new Set(rootEngines)).toEqual(new Set([other]));
        expect(await turnEngines(testApp(), childOf(fixture, 1))).toEqual([
          other,
        ]);
      });
    });

    describe("agent-teams:message-on-target-engine", () => {
      it("runs a message from a root on one engine to a root on the other on the target's engine", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        await setChannelEngine(testApp(), OTHER_CHANNEL_ID, other);
        const target = `slack:${OTHER_CHANNEL_ID}:${fixture.slackTs(OTHER_TS)}`;
        fixture.model.replyIn("TARGET-ROOT", "Waiting.", ...SPARE_STEPS);
        fixture.model.replyIn(
          PERSON_TEXT,
          calls(messageAgent(target, "CROSS-NOTE")),
          "Sent.",
          ...SPARE_STEPS,
        );
        await fixture.slackEvent(
          mentionIn(OTHER_CHANNEL_ID, "TARGET-ROOT", fixture.slackTs(OTHER_TS)),
        );
        await fixture.drain();

        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(
          promptWith(prompts, "CROSS-NOTE\n</agent-message>"),
        ).toBeDefined();
        expect(
          await turnEngines(testApp(), fixture.conversationId(THREAD_TS)),
        ).toEqual([engine]);
        expect(await turnEngines(testApp(), target)).toEqual([other, other]);
      });
    });

    describe("agent-teams:child-message-after-root-moves", () => {
      it("sends a running child's message to its root on the root's new engine", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const held = heldReply(calls(listAgents));
        fixture.model.replyIn(
          "TASK-CHILD",
          held.step,
          calls(messageAgent("parent", "UP-NOTE")),
          "Child done.",
          ...SPARE_STEPS,
        );
        fixture.model.reply(
          calls(startAgent({ task: "TASK-CHILD." })),
          "Started.",
          ...SPARE_STEPS,
        );
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await held.requested;
        await fixture.settleNewWork(async () => {});

        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        held.release();
        await settle(fixture);
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(promptWith(prompts, "UP-NOTE\n</agent-message>")).toBeDefined();
        const root = fixture.conversationId(THREAD_TS);
        expect((await turnEngines(testApp(), root)).slice(1)).not.toContain(
          engine,
        );
        expect(await turnEngines(testApp(), childOf(fixture, 1))).toEqual([
          engine,
        ]);
      });
    });

    describe("agent-teams:thread-in-space-engine", () => {
      it("runs a Thread that a Conversation in a Space on the other engine starts there", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const space = spaceSchema.parse(
          await (
            await fixture.webRequest("/api/spaces", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ name: "Engines" }),
            })
          ).json(),
        );
        await setSpaceEngine(testApp(), space.id, other);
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

        const started = await fixture.webRequest("/api/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            idempotencyKey: crypto.randomUUID(),
            message: PERSON_TEXT,
            spaceId: space.id,
            uploadIds: [],
          }),
        });
        const { threadId: conversationId } = (await started.json()) as {
          threadId: string;
        };
        await settle(fixture);

        expect(new Set(await turnEngines(testApp(), conversationId))).toEqual(
          new Set([other]),
        );
        expect(await turnEngines(testApp(), childOf(fixture, 1))).toEqual([
          other,
        ]);
      });
    });

    describe("turn-lifecycle:tree-stop-across-engines", () => {
      it("stops a tree whose children run on both engines after its channel moves", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        // Each held step calls a tool, so a Turn that goes on asks again.
        const first = heldReply(calls(listAgents));
        const second = heldReply(calls(listAgents));
        fixture.model.replyIn(
          "TASK-FIRST",
          first.step,
          "FIRST-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "TASK-SECOND",
          second.step,
          "SECOND-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "MORE-WORK",
          calls(startAgent({ task: "TASK-SECOND." })),
          "Started again.",
          ...SPARE_STEPS,
        );
        fixture.model.reply(
          calls(startAgent({ task: "TASK-FIRST." })),
          "Started.",
          ...SPARE_STEPS,
        );
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await first.requested;
        await fixture.settleNewWork(async () => {});

        await setChannelEngine(testApp(), TEST_CHANNEL_ID, other);
        await fixture.mention({
          text: "MORE-WORK",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
        });
        await second.requested;
        // Slack's stop is handled after its ack. Release the held steps only
        // once the stop is stored, so each Turn's next step check sees it.
        await fixture.settleNewWork(() =>
          fixture.stopButton({ eventTs: STOP_TS, threadTs: THREAD_TS }),
        );
        first.release();
        second.release();
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        // Neither stopped Turn takes another step.
        expect(requestsWith(prompts, "TASK-FIRST")).toBe(1);
        expect(requestsWith(prompts, "TASK-SECOND")).toBe(1);
        expect(promptWith(prompts, "FIRST-DONE")).toBeUndefined();
        expect(promptWith(prompts, "SECOND-DONE")).toBeUndefined();
        const rootPrompts = prompts.filter((prompt) =>
          messageTexts(prompt).some((text) => text.includes(PERSON_TEXT)),
        );
        const firstChild = JSON.parse(rootResults(rootPrompts, 1)[0]!)
          .conversation_id as string;
        const secondChild = JSON.parse(
          rootResults(
            rootPrompts,
            rootPrompts.findIndex((prompt) =>
              messageTexts(prompt).some((text) => text.includes("MORE-WORK")),
            ) + 1,
          )[0]!,
        ).conversation_id as string;
        expect(await turnEngines(testApp(), firstChild)).toEqual([engine]);
        expect(await turnEngines(testApp(), secondChild)).toEqual([other]);
        for (const child of [firstChild, secondChild]) {
          const ended = (await fixture.events(child))
            .filter((event) => event.type === "turn_completed")
            .map((event) => event.payload["outcome"]);
          expect(ended).toEqual(["cancelled"]);
        }
      });
    });
  },
);
