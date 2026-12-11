// Watch Events: a provider Event that matches an active Watch becomes
// automated input in the watching Conversation, once per Event, with an
// Event Message in its transcript.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000800";
const DEPLOY = "deploy-77";
const EVENT_ROUTE = "/parity/watch-deploy-events";
const INTENT = "Tell the person when the deploy finishes.";
const LABEL = `Deploy ${DEPLOY}`;
const FINISHED = "Deploy deploy-77 finished on prod.";
const WATCHING = "Watching the deploy.";
const REPORT = "The deploy finished.";

const eventBodySchema = z.object({
  key: z.string(),
  environment: z.string(),
});

// A provider plugin whose route publishes a deploy Event, as a webhook does.
const deployPlugin = defineJuniorPlugin({
  manifest: {
    name: "parity-watch-deploys",
    displayName: "Parity watch deploys",
    description: "Deploy Events for parity tests",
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
        handler: async (request) => {
          const body = eventBodySchema.parse(await request.json());
          await ctx.events.publish({
            eventKey: body.key,
            eventType: "deploy.finished",
            identifier: DEPLOY,
            occurredAtMs: Date.now(),
            trustedSummary: FINISHED,
            data: { environment: body.environment },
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
  fixture.model.reply(WATCHING);
  await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
  await fixture.drain();
  const watch = async (
    input: { expiresAtMs?: number; match?: Record<string, string> } = {},
  ) =>
    await fixture.watch({
      conversationId: fixture.conversationId(THREAD_TS),
      events: ["deploy.finished"],
      expiresAtMs: Date.now() + 3_600_000,
      identifier: DEPLOY,
      intent: INTENT,
      label: LABEL,
      namespace: "parity-watch-deploys",
      resourceType: "deploy",
      ...input,
    });
  const finish = async (key: string, environment = "prod") => {
    await fixture.pluginRoute(EVENT_ROUTE, { key, environment });
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
  };
  return { fixture, watch, finish };
}

describe.each(ENGINES)("Watch Events on %s", { timeout: 60_000 }, (engine) => {
  describe("intake:watch-event-starts-turn", () => {
    it("starts a Turn whose input carries the Watch's intent, label and summary", async () => {
      const { fixture, watch, finish } = await watchingDeploy(engine);
      await watch();
      fixture.model.reply(REPORT);

      await finish("deploy-77:finished");

      expect(fixture.model.agentRequests()).toBe(2);
      const prompt = messageTexts(fixture.model.agentPrompts()[1]!).join("\n");
      expect(prompt).toContain(INTENT);
      expect(prompt).toContain(LABEL);
      expect(prompt).toContain(FINISHED);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([WATCHING, REPORT]);
    });
  });

  describe("intake:watch-event-dedupe", () => {
    it("adds no second input when the provider sends the same Event again", async () => {
      const { fixture, watch, finish } = await watchingDeploy(engine);
      await watch();
      fixture.model.reply(REPORT, "Again.");

      await finish("deploy-77:finished");
      await finish("deploy-77:finished");

      expect(fixture.model.agentRequests()).toBe(2);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([WATCHING, REPORT]);
    });

    it("drops an Event for an expired Watch", async () => {
      const { fixture, watch, finish } = await watchingDeploy(engine);
      await watch({ expiresAtMs: Date.now() + 1_000 });
      await fixture.advanceTime(2);

      await finish("deploy-77:finished");

      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([WATCHING]);
    });

    it("drops an Event that does not satisfy the Watch's match facts", async () => {
      const { fixture, watch, finish } = await watchingDeploy(engine);
      await watch({ match: { environment: "prod" } });
      fixture.model.reply(REPORT);

      await finish("deploy-77:staging", "staging");
      expect(fixture.model.agentRequests()).toBe(1);

      await finish("deploy-77:prod");
      expect(fixture.model.agentRequests()).toBe(2);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([WATCHING, REPORT]);
    });
  });

  describe("intake:event-message-meta", () => {
    it("records the Event on the Event Turn's visible Message", async () => {
      const { fixture, watch, finish } = await watchingDeploy(engine);
      const { id: watchId } = await watch();
      fixture.model.reply(REPORT);

      await finish("deploy-77:finished");

      const messages = (
        await fixture.events(fixture.conversationId(THREAD_TS))
      ).filter((event) => event.type === "message");
      expect(messages[2]?.payload["meta"]).toEqual({
        author: {
          fullName: "System event",
          isBot: true,
          userId: "UJRNEVENT",
          userName: "junior-event",
        },
        eventIdentifier: DEPLOY,
        eventNamespace: "parity-watch-deploys",
        eventType: "deploy.finished",
        eventWatchId: watchId,
        explicitMention: true,
        replied: false,
        trustedSummary: FINISHED,
      });
    });
  });
});
