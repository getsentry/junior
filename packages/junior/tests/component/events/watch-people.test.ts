import { getAppContext } from "@/app/context";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import {
  createSlackSource,
  defineJuniorPlugin,
  type ToolRegistrationHookContext,
} from "@sentry/junior-plugin-api";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineJuniorPlugins } from "@/app";
import { closeDb } from "@/chat/db";
import { ingestEvent } from "@/chat/events/ingest";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { disconnectStateAdapter } from "@/chat/state/adapter";
import { getConversationWorkState } from "@/chat/task-execution/store";
import {
  CONVERSATION_ID,
  SLACK_DESTINATION,
  createConversationWorkQueueTestAdapter,
} from "../../fixtures/conversation-work";
import { seedLinkedPerson } from "../../fixtures/slack-user";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

describe("Watch Event people", () => {
  afterEach(async () => {
    await closeDb();
    await disconnectStateAdapter();
  });

  it("mentions linked Event people and applies Watch guidance per event", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let events: ToolRegistrationHookContext["events"] | undefined;
    await createApp({
      conversationWork: () => ({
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
    await seedLinkedPerson({
      email: "requester@example.com",
      linked: {
        handle: "Requester",
        provider: "demo",
        subjectId: "demo-Requester",
      },
      slackUserId: "U123",
    });
    await seedLinkedPerson({
      email: "coauthor@example.com",
      slackUserId: "U456",
    });
    // The same person in another Slack workspace is neither ambiguous nor
    // mentioned.
    await seedLinkedPerson({
      email: "coauthor@example.com",
      slackTeamId: "T999",
      slackUserId: "U999",
    });
    getPluginTools({
      app: getAppContext(),
      turnTools: rootTurnTools,
      conversationId: CONVERSATION_ID,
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
        getAppContext(),
        {
          eventKey: `delivery-${eventType}`,
          eventType,
          occurredAtMs: Date.now(),
          namespace: "demo",
          identifier: "job-1",
          trustedSummary: `Demo job 1: ${eventType}.`,
          // The trust decision names the author by account id. The Event
          // still calls them by its own handle.
          author: { handle: "REQUESTER", subjectId: "demo-Requester" },
          // Handles match without case. Unlinked people and repeats drop out.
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

    const work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    const [succeeded, failed] = (work?.messages ?? []).map(
      (message) => message.input.text,
    );
    // The doer is in the people involved, so they are listed once, with the
    // handle that the Event uses for them.
    expect(succeeded).toContain(
      '<people><@U123> (did what this Event describes; called "REQUESTER" in the Event data), <@U456></people>\n',
    );
    expect(succeeded).not.toContain("<done-by>");
    expect(succeeded).toContain("Tell the people involved.");
    // Watch guidance applies only to its own event type.
    expect(failed).toContain(
      '<people><@U123> (did what this Event describes; called "REQUESTER" in the Event data), <@U456></people>\n',
    );
    expect(failed).not.toContain("Tell the people involved.");
  });
});
