import { turnBehavior } from "@/threads/kind-behavior";
import {
  createSlackSource,
  defineJuniorPlugin,
  type ToolRegistrationHookContext,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { THREAD_ID, SLACK_DESTINATION } from "../../fixtures/thread-work";
import { juniorThreads } from "@/db/schema";
import { useAppContext } from "../../fixtures/app-context";
import { buildJuniorSqlThread, useDatabase } from "../../fixtures/sql";
import { createTestApp } from "../../fixtures/test-app";

useDatabase();

const testApp = useAppContext();
const CHILD_ID = "agent:job-owner";

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const resource = {
  identifier: "job-1",
  label: "Demo job 1",
  namespace: "demo",
  supported_events: ["job.failed", "job.started", "job.succeeded"],
  type: "job",
};

async function pluginEvents(threadId = THREAD_ID) {
  let events: ToolRegistrationHookContext["events"] | undefined;
  const { context } = await createTestApp({
    plugins: defineJuniorPlugins([
      defineJuniorPlugin({
        manifest: { name: "demo", displayName: "Demo", description: "Demo" },
        events: {
          resourceTypes: [
            {
              type: "job",
              supportedEvents: ["job.failed", "job.started", "job.succeeded"],
            },
          ],
          events: {
            "job.failed": { reach: "resource" },
            "job.started": { reach: "resource" },
            "job.succeeded": { reach: "resource", terminal: true },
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
  getPluginTools({
    app: context,
    turnTools: rootTurnTools,
    threadId,
    destination: SLACK_DESTINATION,
    egress: { fetch: async () => new Response("ok") },
    source: createSlackSource({
      teamId: "T123",
      channelId: "C123",
      visibility: "public",
    }),
    workspace: {} as any,
  });
  return events!;
}

describe("Quiet Events", () => {
  it("lists only the events that start a Turn in the subscribe result", async () => {
    const events = await pluginEvents();

    await expect(
      events.subscribe({
        events: ["job.failed", "job.succeeded"],
        intent: "Fix the job when it fails.",
        quietEvents: ["job.succeeded"],
        resource,
      }),
    ).resolves.toMatchObject({ events: ["job.failed"] });
  });

  it("lists a terminal Quiet Event for a child agent, whose Turn it starts", async () => {
    await testApp()
      .sql.db()
      .insert(juniorThreads)
      .values([
        buildJuniorSqlThread({ threadId: THREAD_ID }),
        buildJuniorSqlThread({
          threadId: CHILD_ID,
          parentThreadId: THREAD_ID,
          rootThreadId: THREAD_ID,
        }),
      ]);
    const events = await pluginEvents(CHILD_ID);

    await expect(
      events.subscribe({
        events: ["job.failed", "job.started", "job.succeeded"],
        intent: "Fix the job when it fails.",
        quietEvents: ["job.started", "job.succeeded"],
        resource,
      }),
    ).resolves.toMatchObject({ events: ["job.failed", "job.succeeded"] });
  });

  it("rejects a Watch whose every event is quiet", async () => {
    const events = await pluginEvents();

    await expect(
      events.subscribe({
        events: ["job.succeeded"],
        intent: "Know when the job succeeds.",
        quietEvents: ["job.succeeded"],
        resource,
      }),
    ).rejects.toThrow("Watch requires at least one event that starts a Turn");
  });
});
