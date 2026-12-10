// Quiet Events: a Watch can take some Events as Conversation notes that
// start no Turn, and the next Turn reads them.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000600";
const STOP_TS = "1712345.000650";
const DEPLOY = "deploy-42";
const EVENT_ROUTE = "/parity/deploy-events";
const QUIET_NOTE =
  "A Watch received this Event quietly: it started no Turn, and nobody was told.";
const FINISHED = "Deploy deploy-42 finished.";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const eventBodySchema = z.object({ eventType: z.string(), key: z.string() });

// A provider plugin whose route publishes a deploy Event, as a webhook does.
const deployPlugin = defineJuniorPlugin({
  manifest: {
    name: "parity-deploys",
    displayName: "Parity deploys",
    description: "Deploy Events for parity tests",
  },
  events: {
    resourceTypes: [
      { type: "deploy", supportedEvents: ["deploy.failed", "deploy.finished"] },
    ],
    events: {
      "deploy.failed": { reach: "resource" },
      "deploy.finished": { reach: "resource" },
    },
  },
  hooks: {
    routes: (ctx) => [
      {
        path: EVENT_ROUTE,
        method: "POST",
        handler: async (request) => {
          const body = eventBodySchema.parse(await request.json());
          await ctx.events.publish({
            eventKey: body.key,
            eventType: body.eventType,
            identifier: DEPLOY,
            occurredAtMs: Date.now(),
            trustedSummary: FINISHED,
          });
          return new Response(null, { status: 202 });
        },
      },
    ],
  },
});

/** A Conversation where the person asked Junior to watch the deploy. */
async function watchingDeploy(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    plugins: [deployPlugin],
  });
  fixture.model.reply("Watching the deploy.");
  await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
  await fixture.drain();
  return { fixture, ...watchesOf(fixture) };
}

/** Watches of the thread's deploy, the deploy's end, and a later question. */
function watchesOf(fixture: Fixture) {
  const watch = (input: { events: string[]; quietEvents?: string[] }) =>
    fixture.watch({
      conversationId: fixture.conversationId(THREAD_TS),
      expiresAtMs: Date.now() + 3_600_000,
      identifier: DEPLOY,
      intent: "Tell the person how the deploy goes.",
      label: `Deploy ${DEPLOY}`,
      namespace: "parity-deploys",
      resourceType: "deploy",
      ...input,
    });
  const finish = async () => {
    await fixture.pluginRoute(EVENT_ROUTE, {
      eventType: "deploy.finished",
      key: "deploy-42:finished",
    });
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
  };
  const ask = async () => {
    await fixture.mention({
      text: "how did the deploy go?",
      ts: "1712345.000700",
      threadTs: THREAD_TS,
    });
    await fixture.drain();
    return messageTexts(fixture.model.agentPrompts().at(-1)!).join("\n");
  };
  return { watch, finish, ask };
}

describe.each(ENGINES)("Quiet Events on %s", { timeout: 60_000 }, (engine) => {
  describe("intake:quiet-event-note", () => {
    it("starts no Turn for a quiet Event, and the next Turn reads its note", async () => {
      const { fixture, watch, finish, ask } = await watchingDeploy(engine);
      await watch({
        events: ["deploy.failed", "deploy.finished"],
        quietEvents: ["deploy.finished"],
      });

      await finish();

      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Watching the deploy."]);
      fixture.model.reply("It finished.");
      const prompt = await ask();
      expect(prompt).toContain(QUIET_NOTE);
      expect(prompt).toContain(FINISHED);
    });

    it("adds no note when another Watch starts a Turn for the same Event", async () => {
      const { fixture, watch, finish, ask } = await watchingDeploy(engine);
      await watch({
        events: ["deploy.failed", "deploy.finished"],
        quietEvents: ["deploy.finished"],
      });
      await watch({ events: ["deploy.finished"] });
      fixture.model.reply("The deploy finished.");

      await finish();

      expect(fixture.model.agentRequests()).toBe(2);
      fixture.model.reply("It finished.");
      expect(await ask()).not.toContain(QUIET_NOTE);
    });

    it("adds the note when a stop holds the other Watch's Event", async () => {
      const fixture = await createEngineFixture({
        engine,
        plugins: [deployPlugin],
      });
      const step = heldReply("Watching the deploy.");
      fixture.model.reply(step);
      await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
      await step.requested;
      await fixture.stopButton({ eventTs: STOP_TS, threadTs: THREAD_TS });
      await fixture.drain();
      const { watch, finish, ask } = watchesOf(fixture);
      await watch({
        events: ["deploy.failed", "deploy.finished"],
        quietEvents: ["deploy.finished"],
      });
      await watch({ events: ["deploy.finished"] });

      await finish();

      expect(fixture.model.agentRequests()).toBe(1);
      fixture.model.reply("It finished.");
      expect(await ask()).toContain(QUIET_NOTE);
    });
  });

  describe("model-prompt:conversation-notes-once", () => {
    it("shows the note once, in the next Turn's conversation notes", async () => {
      const { fixture, watch, finish, ask } = await watchingDeploy(engine);
      await watch({
        events: ["deploy.failed", "deploy.finished"],
        quietEvents: ["deploy.finished"],
      });
      await finish();
      fixture.model.reply("It finished.", "Nothing new.");

      await ask();
      await fixture.mention({
        text: "anything else?",
        ts: "1712345.000800",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const contexts = fixture.model
        .agentPrompts()
        .slice(1)
        .map((prompt) =>
          messageTexts(prompt)
            .filter((text) => text.includes("<runtime-turn-context>"))
            .at(-1)!,
        );
      expect(contexts[0]).toMatch(
        new RegExp(
          `<conversation-notes>[\\s\\S]*${QUIET_NOTE}[\\s\\S]*</conversation-notes>`,
        ),
      );
      expect(contexts[1]).not.toContain("<conversation-notes>");
    });
  });
});
