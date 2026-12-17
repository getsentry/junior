import { turnBehavior } from "@/threads/kind-behavior";
import {
  createSlackSource,
  defineJuniorPlugin,
  type ToolRegistrationHookContext,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { ingestEvent } from "@/chat/events/ingest";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { getThreadWorkState } from "@/chat/task-execution/store";
import {
  THREAD_ID,
  SLACK_DESTINATION,
  createThreadWorkQueueTestAdapter,
} from "../../fixtures/thread-work";
import { seedLinkedPerson } from "../../fixtures/slack-user";
import { useDatabase } from "../../fixtures/sql";
import { createTestApp } from "../../fixtures/test-app";
import { useMainTurnEngine } from "../../fixtures/main-turn-engine";

useMainTurnEngine();

useDatabase();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

describe("Watch Event people", () => {
  it("mentions linked Event people and applies Watch guidance per event", async () => {
    const queue = createThreadWorkQueueTestAdapter();
    let events: ToolRegistrationHookContext["events"] | undefined;
    const created = await createTestApp({
      threadWork: () => ({
        queue,
        run: async () => ({ status: "completed" }),
      }),
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: { name: "demo", displayName: "Demo", description: "Demo" },
          events: {
            resourceTypes: [
              { type: "job", supportedEvents: ["job.failed", "job.succeeded"] },
            ],
            events: {
              "job.failed": { reach: "resource" },
              "job.succeeded": { reach: "resource" },
            },
          },
          hooks: {
            tools() {
              return {};
            },
            disabledTools(ctx) {
              events = ctx.events;
              return {};
            },
          },
        }),
      ]),
    });
    await seedLinkedPerson(created.context, {
      email: "requester@example.com",
      linked: {
        handle: "Requester",
        provider: "demo",
        subjectId: "demo-Requester",
      },
      slackUserId: "U123",
    });
    await seedLinkedPerson(created.context, {
      email: "coauthor@example.com",
      slackUserId: "U456",
    });
    await seedLinkedPerson(created.context, {
      email: "coauthor@example.com",
      slackTeamId: "T999",
      slackUserId: "U999",
    });
    getPluginTools({
      app: created.context,
      turnTools: rootTurnTools,
      threadId: THREAD_ID,
      destination: SLACK_DESTINATION,
      egress: { fetch: async () => new Response("ok") },
      source: createSlackSource({
        teamId: "T123",
        channelId: "C123",
        visibility: "public",
      }),
      workspace: {} as any,
    });
    await events!.subscribe({
      events: ["job.failed", "job.succeeded"],
      guidance: { "job.succeeded": "Tell the people involved." },
      intent: "Watch the job.",
      resource: {
        identifier: "job-1",
        label: "Demo job 1",
        namespace: "demo",
        supported_events: ["job.failed", "job.succeeded"],
        type: "job",
      },
    });

    for (const eventType of ["job.succeeded", "job.failed"]) {
      await ingestEvent(
        created.context,
        {
          eventKey: `delivery-${eventType}`,
          eventType,
          occurredAtMs: Date.now(),
          namespace: "demo",
          identifier: "job-1",
          trustedSummary: `Demo job 1: ${eventType}.`,
          author: { handle: "REQUESTER", subjectId: "demo-Requester" },
          people: [
            { provider: "demo", handle: "requester" },
            { email: "CoAuthor@example.com" },
            { provider: "demo", handle: "unlinked" },
            { email: "requester@example.com" },
          ],
        },
        {
          queue,
          slackTeamId: "T123",
        },
      );
    }

    const work = await getThreadWorkState({
      state: created.context.state,
      threadId: THREAD_ID,
    });
    const [succeeded, failed] = (work?.messages ?? []).map(
      (message) => message.input.text,
    );
    expect(succeeded).toContain(
      '<people><@U123> (did what this Event describes; called "REQUESTER" in the Event data), <@U456></people>\n',
    );
    expect(succeeded).not.toContain("<done-by>");
    expect(succeeded).toContain("Tell the people involved.");
    expect(failed).toContain(
      '<people><@U123> (did what this Event describes; called "REQUESTER" in the Event data), <@U456></people>\n',
    );
    expect(failed).not.toContain("Tell the people involved.");
  });
});
