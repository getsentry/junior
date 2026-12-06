// Watches on a child agent's updates: another Conversation that watches the
// child hears when the child's Turns end or wait on a person, on each engine.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { AGENT_RESOURCE_TYPE } from "@/chat/conversations/watch-events";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  messageAgent,
  resultsIn,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";
import {
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";

const WATCHER_TS = "1712345.000050";
const DEPLOY = "deploy-7";
const DEPLOY_SUMMARY = "Deploy deploy-7 finished.";
const EVENT_ROUTE = "/parity/watched-deploys";

// A provider plugin whose route publishes a deploy Event, as a webhook does.
const deployPlugin = defineJuniorPlugin({
  manifest: {
    name: "parity-watched-deploys",
    displayName: "Parity watched deploys",
    description: "Deploy Events for agent update parity tests",
  },
  events: {
    resourceTypes: [{ type: "deploy", supportedEvents: ["deploy.finished"] }],
    events: { "deploy.finished": { reach: "resource" } },
  },
  hooks: {
    routes: (ctx) => [
      {
        path: EVENT_ROUTE,
        method: "POST",
        handler: async () => {
          await ctx.events.publish({
            eventKey: `${DEPLOY}:finished`,
            eventType: "deploy.finished",
            identifier: DEPLOY,
            occurredAtMs: Date.now(),
            trustedSummary: DEPLOY_SUMMARY,
          });
          return new Response(null, { status: 202 });
        },
      },
    ],
  },
});

// Each agent result that a Watch delivered, in request order.
function watchResults(prompts: readonly AgentPrompt[]): string[] {
  return [
    ...new Set(
      prompts.flatMap((prompt) =>
        messageTexts(prompt).flatMap(
          (text) =>
            text.match(
              /<agent-result [^>]*source="watch"[^>]*>[^]*?<\/agent-result>/g,
            ) ?? [],
        ),
      ),
    ),
  ];
}

/**
 * A channel root that watches the child agent of another root, the starter.
 * The starter is a channel thread, or a direct message, which the channel
 * cannot read. The child answers its first task before the Watch
 * exists, and `messageChild` gives it a second Turn.
 */
async function watchedChild(
  engine: Engine,
  {
    starter = "channel",
    kind = "task",
    deployStep = "DEPLOY-NOTED",
    personStep,
  }: {
    starter?: "channel" | "dm";
    kind?: "task" | "thread";
    /** How the child answers its deploy Event. */
    deployStep?: AgentStep | string;
    /** How the child answers a person's PERSON-IN-THREAD: a step, or steps. */
    personStep?: AgentStep | Array<AgentStep | string>;
  } = {},
) {
  const fixture = await createEngineFixture({
    engine,
    plugins: [deployPlugin],
  });
  // Later requests hold earlier texts, so the newest text routes first.
  if (personStep) {
    fixture.model.replyIn(
      "PERSON-IN-THREAD",
      ...(Array.isArray(personStep) ? personStep : [personStep, ""]),
      ...SPARE_STEPS,
    );
  }
  // The update's text reaches the starter and each watcher.
  fixture.model.replyIn("SECOND-DONE", "Noted.", ...SPARE_STEPS);
  fixture.model.replyIn("AGAIN-WATCHED", "SECOND-DONE", ...SPARE_STEPS);
  fixture.model.replyIn(DEPLOY_SUMMARY, deployStep, ...SPARE_STEPS);
  fixture.model.replyIn("TASK-WATCHED", "FIRST-DONE", ...SPARE_STEPS);
  fixture.model.replyIn(
    "FOLLOW-UP",
    calls(messageAgent("worker", "AGAIN-WATCHED")),
    "Sent.",
    ...SPARE_STEPS,
  );
  fixture.model.replyIn("WATCH-WORKER", "Watching.", ...SPARE_STEPS);
  fixture.model.reply(
    calls(startAgent({ task: "TASK-WATCHED.", name: "worker", kind })),
    "Started.",
    ...SPARE_STEPS,
  );

  const settle = async () => {
    await fixture.drain();
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
    return fixture.model.agentPrompts();
  };
  await fixture.mention({ text: "WATCH-WORKER", ts: WATCHER_TS });
  await fixture.drain();
  if (starter === "dm") {
    await fixture.directMessage({ text: PERSON_TEXT, ts: THREAD_TS });
  } else {
    await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
  }
  // The starter reads the child's first result.
  await settle();
  const childId: string = JSON.parse(
    resultsIn(fixture.model.agentPrompts(), PERSON_TEXT)[0]!,
  ).conversation_id;
  await fixture.watch({
    conversationId: fixture.conversationId(WATCHER_TS),
    events: [AGENT_UPDATE_EVENT_TYPE],
    expiresAtMs: Date.now() + 3_600_000,
    identifier: childId,
    intent: "Tell the person what the worker did.",
    label: "The worker",
    namespace: CORE_EVENT_NAMESPACE,
    resourceType: AGENT_RESOURCE_TYPE,
  });
  const messageChild = async () => {
    if (starter === "dm") {
      await fixture.slackEvent({
        type: "message",
        channel_type: "im",
        channel: TEST_DM_CHANNEL_ID,
        user: TEST_USER_ID,
        text: "FOLLOW-UP",
        ts: fixture.slackTs("1712345.000300"),
        event_ts: fixture.slackTs("1712345.000300"),
        thread_ts: fixture.slackTs(THREAD_TS),
      });
    } else {
      await fixture.mention({
        text: "FOLLOW-UP",
        ts: "1712345.000300",
        threadTs: THREAD_TS,
      });
    }
    return await settle();
  };
  return { fixture, childId, messageChild, settle };
}

/**
 * The child watches a deploy, and the deploy finishes. Returns every model
 * request once the child's update had time to arrive.
 */
async function deployFinishes(
  fixture: Awaited<ReturnType<typeof watchedChild>>["fixture"],
  childId: string,
  settle: () => Promise<readonly AgentPrompt[]>,
) {
  await fixture.watch({
    conversationId: childId,
    events: ["deploy.finished"],
    expiresAtMs: Date.now() + 3_600_000,
    identifier: DEPLOY,
    intent: "Tell the starter when the deploy finishes.",
    label: `Deploy ${DEPLOY}`,
    namespace: "parity-watched-deploys",
    resourceType: "deploy",
  });
  await fixture.pluginRoute(EVENT_ROUTE, {});
  // One Event window for the deploy Event, one for the child's update.
  await settle();
  return await settle();
}

describe.each(ENGINES)(
  "Agent update Watches on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:watch-access-fails-closed", () => {
      it("delivers the update of a child that the watcher can read", async () => {
        const { childId, messageChild } = await watchedChild(engine);

        const results = watchResults(await messageChild());
        expect(results).toHaveLength(1);
        expect(results[0]).toMatch(
          new RegExp(
            `^<agent-result conversation_id="${childId}"[^>]* source="watch" status="done"`,
          ),
        );
        expect(results[0]).toContain("SECOND-DONE");
      });

      it("delivers nothing that the watcher cannot read", async () => {
        const { messageChild } = await watchedChild(engine, { starter: "dm" });

        const prompts = await messageChild();
        // The child's second Turn ended and reported to its starter.
        expect(
          prompts.some((prompt) =>
            messageTexts(prompt).join().includes("SECOND-DONE"),
          ),
        ).toBe(true);
        expect(watchResults(prompts)).toEqual([]);
      });
    });

    describe("agent-teams:watch-quiet-update-note", () => {
      it("adds no quiet note when another Watch of the watcher starts a Turn for the update", async () => {
        const { fixture, childId, messageChild, settle } =
          await watchedChild(engine);
        // createWatch refuses a Watch whose every event is quiet, and an
        // agent sends only agent.update, so this Watch names one more event.
        await fixture.watch({
          conversationId: fixture.conversationId(WATCHER_TS),
          events: [AGENT_UPDATE_EVENT_TYPE, "agent.retired"],
          quietEvents: [AGENT_UPDATE_EVENT_TYPE],
          expiresAtMs: Date.now() + 3_600_000,
          identifier: childId,
          intent: "Keep track of the worker.",
          label: "The worker, quietly",
          namespace: CORE_EVENT_NAMESPACE,
          resourceType: AGENT_RESOURCE_TYPE,
        });

        expect(watchResults(await messageChild())).toHaveLength(1);
        fixture.model.replyIn("WATCHER-AGAIN", "Still here.", ...SPARE_STEPS);
        await fixture.mention({
          text: "WATCHER-AGAIN",
          ts: "1712345.000500",
          threadTs: WATCHER_TS,
        });
        const prompts = await settle();

        expect(prompts.flatMap(messageTexts).join("\n")).not.toContain(
          "A Watch received this Event quietly",
        );
      });
    });

    describe("agent-teams:stopped-keeps-watches", () => {
      it("tells the child's Watch that a stop stopped it", async () => {
        const { fixture, childId, settle } = await watchedChild(engine);

        await fixture.threadMessage({
          text: "stop",
          ts: "1712345.000400",
          threadTs: THREAD_TS,
        });
        const results = watchResults(await settle());

        expect(results).toHaveLength(1);
        expect(results[0]).toMatch(
          new RegExp(
            `^<agent-result conversation_id="${childId}"[^>]* source="watch" status="stopped"`,
          ),
        );
      });
    });

    describe("agent-teams:result-watch-event-turn-skip", () => {
      it("skips a Turn that only the child's own Watch Events started", async () => {
        const { fixture, childId, messageChild, settle } =
          await watchedChild(engine);
        const afterEvent = await deployFinishes(fixture, childId, settle);
        expect(
          afterEvent.some((prompt) =>
            messageTexts(prompt).join().includes("DEPLOY-NOTED"),
          ),
        ).toBe(true);
        expect(watchResults(afterEvent)).toEqual([]);

        // A Turn that a message started still reaches the Watch.
        const results = watchResults(await messageChild());
        expect(results).toHaveLength(1);
        expect(results[0]).toContain("SECOND-DONE");
      });

      it("still reports a failed Turn that only Watch Events started", async () => {
        const { fixture, childId, settle } = await watchedChild(engine, {
          deployStep: { text: "", error: { status: 400, message: "Bad" } },
        });

        const results = watchResults(
          await deployFinishes(fixture, childId, settle),
        );
        expect(results).toHaveLength(1);
        expect(results[0]).toMatch(/ source="watch" status="failed"/);
      });
    });

    describe("agent-teams:result-waiting-not-to-starter", () => {
      it("tells the Thread's Watch once that it waits on a person, and its parent nothing", async () => {
        const { fixture, childId, settle } = await watchedChild(engine, {
          kind: "thread",
          personStep: [
            calls({
              name: "askUserQuestion",
              arguments: {
                questions: [
                  {
                    question: "Ship it?",
                    header: "Ship",
                    options: [
                      { label: "Ship", description: "Ship." },
                      { label: "Wait", description: "Wait." },
                    ],
                  },
                ],
              },
            }),
            "Asked.",
          ],
        });

        await fixture.webJoin(fixture.conversationId(THREAD_TS));
        await fixture.webMessage({
          text: "PERSON-IN-THREAD",
          conversationId: childId,
        });
        await settle();
        const prompts = await settle();

        const watcherInputs = (
          await fixture.events(fixture.conversationId(WATCHER_TS))
        ).flatMap((event) =>
          event.type === "message" && event.payload["role"] === "user"
            ? [String(event.payload["text"])]
            : [],
        );
        const waiting = watcherInputs.flatMap(
          (text) =>
            text.match(
              /<agent-result [^>]*source="watch" status="waiting"[^>]*>[^]*?<\/agent-result>/g,
            ) ?? [],
        );
        expect(waiting).toEqual([expect.stringContaining("Ship it?")]);
        const parent = prompts.flatMap((prompt) =>
          messageTexts(prompt).flatMap(
            (text) =>
              text.match(
                /<agent-result [^>]*source="child_agent" status="(\w+)"[^>]*>[^]*?<\/agent-result>/g,
              ) ?? [],
          ),
        );
        // The parent hears that the person's Turn ended, but not the wait.
        expect(parent).toContainEqual(
          expect.stringMatching(/Asked\.\n<\/agent-result>$/),
        );
        expect(
          parent.filter((text) => text.includes('status="waiting"')),
        ).toEqual([]);
      });
    });

    describe("agent-teams:result-noreply-note-to-watch", () => {
      it("sends a Thread's noReply note to its parent and its Watch", async () => {
        const { fixture, childId, settle } = await watchedChild(engine, {
          kind: "thread",
          personStep: {
            text: "",
            toolCalls: [{ name: "noReply", arguments: { note: "QUIET-NOTE" } }],
          },
        });

        await fixture.webJoin(fixture.conversationId(THREAD_TS));
        await fixture.webMessage({
          text: "PERSON-IN-THREAD",
          conversationId: childId,
        });
        const prompts = await settle();

        const [watched] = watchResults(prompts);
        expect(watched).toMatch(/ source="watch" status="done"/);
        expect(watched).toContain("QUIET-NOTE");
        const parent = prompts.flatMap((prompt) =>
          messageTexts(prompt).filter(
            (text) =>
              text.includes('source="child_agent" status="done"') &&
              text.includes("QUIET-NOTE"),
          ),
        );
        expect(parent).not.toEqual([]);
        // The Turn sent no reply, whoever heard of it.
        const outcomes = (await fixture.events(childId))
          .filter((event) => event.type === "turn_completed")
          .map((event) => event.payload["outcome"]);
        expect(outcomes.at(-1)).toBe("no_reply");
      });
    });
  },
);
