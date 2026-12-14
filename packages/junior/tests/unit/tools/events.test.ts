import { turnBehavior } from "@/threads/kind-behavior";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { eventCatalogEntry } from "@/chat/events/catalog";
import { listWatches } from "@/chat/events/store";
import { planToolExposure } from "@/chat/tool-exposure";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

import { createListWatchesTool } from "@/chat/tools/list-watches";
import { createSearchEventTypesTool } from "@/chat/tools/search-event-types";
import { createStopWatchingResourcesTool } from "@/chat/tools/stop-watches";
import { createWatchEventsTool } from "@/chat/tools/watch-events";
import { createWatchTimerTool } from "@/chat/tools/watch-timer";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

/** The watches that the tools stored for `conversationId`. */
const storedWatches = (conversationId = "slack:C123:1712345.0001") =>
  listWatches(testApp(), { conversationId });

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

function toolContext(): ToolRuntimeContext {
  return {
    app: testApp(),
    turnTools: rootTurnTools,
    conversationId: "slack:C123:1712345.0001",
    destination: {
      platform: "slack",
      teamId: "T123",
      channelId: "C123",
    },
    source: createSlackSource({
      teamId: "T123",
      channelId: "C123",
      threadTs: "1712345.0001",
      visibility: "public",
    }),
    egress: {
      async fetch() {
        return new Response("ok");
      },
    },
    workspace: {} as ToolRuntimeContext["workspace"],
  };
}

const GITHUB_EVENTS = {
  github: eventCatalogEntry({
    resourceTypes: [
      {
        type: "pull_request",
        supportedEvents: [
          "pull_request.checks.failed",
          "pull_request.review.changes_requested",
        ],
        suggestedEvents: ["pull_request.checks.failed"],
      },
    ],
    events: {
      "pull_request.checks.failed": { reach: "resource" },
      "pull_request.review.changes_requested": { reach: "resource" },
    },
    normalizeIdentifier: (identifier: string) => identifier.toLowerCase(),
  }),
};

const VERCEL_EVENTS = {
  vercel: eventCatalogEntry({
    resourceTypes: [
      { type: "deployment", supportedEvents: ["deployment.succeeded"] },
    ],
    events: { "deployment.succeeded": { reach: "resource" } },
  }),
};

describe("event tools", () => {
  it("returns the inverse action after creating a resource watch", async () => {
    const tool = createWatchEventsTool(toolContext(), GITHUB_EVENTS);

    const result = await tool.execute!(
      {
        identifier: "GetSentry/Junior#1",
        namespace: "github",
        resource_type: "pull_request",
        label: "GitHub PR #1",
        events: [
          "pull_request.checks.failed",
          "pull_request.review.changes_requested",
        ],
        intent: "Report failed checks and requested changes.",
      },
      {},
    );

    const [watch, ...others] = await storedWatches();
    expect(others).toEqual([]);
    expect(watch).toMatchObject({ identifier: "getsentry/junior#1" });
    expect(result).toMatchObject({
      subscription_status: "active",
      expires_at: new Date(watch!.expiresAtMs).toISOString(),
      stop_watching: {
        execution_tool: "executeTool",
        execution_example: {
          tool_name: "stopWatchingResources",
          arguments: { id: watch!.id },
        },
      },
    });
  });

  it("stores the current conversation id for agent child turns", async () => {
    const tool = createWatchEventsTool(
      {
        ...toolContext(),
        conversationId: "agent:deadbeefcafebabe",
      },
      GITHUB_EVENTS,
    );

    await tool.execute!(
      {
        identifier: "getsentry/junior#1",
        namespace: "github",
        resource_type: "pull_request",
        label: "GitHub PR #1",
        events: ["pull_request.checks.failed"],
        intent: "Report failed checks.",
      },
      {},
    );

    await expect(storedWatches("agent:deadbeefcafebabe")).resolves.toEqual([
      expect.objectContaining({ identifier: "getsentry/junior#1" }),
    ]);
  });

  it("loads only watch creation up front among resource-watch tools", () => {
    const exposure = planToolExposure({
      listWatches: createListWatchesTool(toolContext()),
      searchEventTypes: createSearchEventTypesTool(GITHUB_EVENTS),
      stopWatchingResources: createStopWatchingResourcesTool(toolContext()),
      watchEvents: createWatchEventsTool(toolContext(), GITHUB_EVENTS),
      watchTimer: createWatchTimerTool(toolContext()),
    });

    expect(exposure.directTools).toHaveProperty("watchEvents");
    expect(exposure.directTools).not.toHaveProperty("searchEventTypes");
    expect(exposure.directTools).toHaveProperty("watchTimer");
    expect(exposure.directTools).not.toHaveProperty("listWatches");
    expect(exposure.directTools).not.toHaveProperty("stopWatchingResources");
    expect(exposure.catalogTools).toHaveProperty("listWatches");
    expect(exposure.catalogTools["searchEventTypes"]).toMatchObject({
      source: { id: "resource-watches" },
    });
    expect(exposure.catalogTools["stopWatchingResources"]).toMatchObject({
      source: { id: "resource-watches" },
    });
  });

  it("searches enabled event types without creating a watch", async () => {
    const authors = {
      kind: "string" as const,
      description: "GitHub usernames of the pull request authors",
      list: true as const,
      events: ["pull_request.checks.failed"],
    };
    const searchEventTypes = createSearchEventTypesTool({
      ...VERCEL_EVENTS,
      github: eventCatalogEntry({
        ...GITHUB_EVENTS.github,
        resourceTypes: GITHUB_EVENTS.github.resourceTypes.map(
          (resourceType) => ({ ...resourceType, matchFields: { authors } }),
        ),
        events: {
          ...GITHUB_EVENTS.github.events,
          "pull_request.checks.failed": { reach: { anyOf: ["authors"] } },
        },
      }),
    });

    await expect(
      // "events" names nothing in the catalog; the other terms still match.
      searchEventTypes.execute!({ query: "review changes events" }, {}),
    ).resolves.toMatchObject({
      namespace: null,
      total_matches: 1,
      resource_types: [
        {
          namespace: "github",
          type: "pull_request",
          supported_events: [
            "pull_request.checks.failed",
            "pull_request.review.changes_requested",
          ],
          suggested_events: ["pull_request.checks.failed"],
          // The agent needs `events` to pick events that the filter matches.
          match_fields: { authors },
        },
      ],
      // The reach of each event is given once for its namespace.
      namespaces: [
        {
          namespace: "github",
          reach: {
            "pull_request.checks.failed": { any_of: ["authors"] },
            "pull_request.review.changes_requested": "resource",
          },
        },
      ],
    });
    await expect(storedWatches()).resolves.toEqual([]);
  });

  it("exposes active plugin namespaces as an enum", () => {
    const tool = createWatchEventsTool(toolContext(), {
      ...VERCEL_EVENTS,
      ...GITHUB_EVENTS,
    });

    expect(tool.inputSchema).toMatchObject({
      properties: {
        events: {
          items: {
            enum: [
              "deployment.succeeded",
              "pull_request.checks.failed",
              "pull_request.review.changes_requested",
            ],
          },
        },
        namespace: { enum: ["github", "vercel"] },
        resource_type: { enum: ["deployment", "pull_request"] },
      },
    });
  });

  it("rejects events unsupported by the selected resource type", async () => {
    const tool = createWatchEventsTool(toolContext(), {
      github: eventCatalogEntry({
        resourceTypes: [
          { type: "issue", supportedEvents: ["issue.closed"] },
          {
            type: "pull_request",
            supportedEvents: ["pull_request.merged"],
          },
        ],
        events: {
          "issue.closed": { reach: "resource" },
          "pull_request.merged": { reach: "resource" },
        },
      }),
    });

    await expect(
      tool.execute!(
        {
          identifier: "getsentry/junior#1",
          namespace: "github",
          resource_type: "issue",
          label: "GitHub issue #1",
          events: ["pull_request.merged"],
          intent: "Report closure.",
        },
        {},
      ),
    ).rejects.toThrow(
      /github issue watch cannot be created\. "pull_request\.merged" is not an event/,
    );
    await expect(storedWatches()).resolves.toEqual([]);
  });

  it("skips events that another watched event covers and says so", async () => {
    const tool = createWatchEventsTool(toolContext(), {
      github: eventCatalogEntry({
        resourceTypes: [
          {
            type: "pull_request",
            supportedEvents: [
              "pull_request.checks.completed",
              "pull_request.checks.passed",
              "pull_request.checks.recovered",
            ],
          },
        ],
        events: {
          "pull_request.checks.completed": { reach: "resource" },
          "pull_request.checks.passed": {
            reach: "resource",
            coveredBy: {
              events: ["pull_request.checks.completed"],
              reason: "it also fires when every suite passes",
            },
          },
          "pull_request.checks.recovered": {
            reach: "resource",
            coveredBy: {
              events: [
                "pull_request.checks.passed",
                "pull_request.checks.completed",
              ],
              reason: "it fires once for each passing suite",
            },
          },
        },
      }),
    });
    const watch = (events: string[], identifier: string) =>
      tool.execute!(
        {
          identifier,
          namespace: "github",
          resource_type: "pull_request",
          label: `GitHub PR ${identifier}`,
          events,
          intent: "Report when CI finishes.",
        },
        {},
      );

    const both = await watch(
      [
        "pull_request.checks.passed",
        "pull_request.checks.recovered",
        "pull_request.checks.completed",
      ],
      "getsentry/junior#1",
    );
    const passed = await watch(
      ["pull_request.checks.passed", "pull_request.checks.recovered"],
      "getsentry/junior#2",
    );
    const recovered = await watch(
      ["pull_request.checks.recovered"],
      "getsentry/junior#3",
    );

    expect(both).toMatchObject({
      events: ["pull_request.checks.completed"],
      note: "Not watched: pull_request.checks.passed, because pull_request.checks.completed covers it: it also fires when every suite passes; pull_request.checks.recovered, because pull_request.checks.completed covers it: it fires once for each passing suite.",
    });
    expect(passed).toMatchObject({
      events: ["pull_request.checks.passed"],
      note: "Not watched: pull_request.checks.recovered, because pull_request.checks.passed covers it: it fires once for each passing suite.",
    });
    expect(recovered).toMatchObject({
      events: ["pull_request.checks.recovered"],
    });
    expect(recovered).not.toHaveProperty("note");
    const stored = await storedWatches();
    expect(
      Object.fromEntries(stored.map((row) => [row.identifier, row.events])),
    ).toEqual({
      "getsentry/junior#1": ["pull_request.checks.completed"],
      "getsentry/junior#2": ["pull_request.checks.passed"],
      "getsentry/junior#3": ["pull_request.checks.recovered"],
    });
  });

  it("rejects a watch duration over 30 days instead of shortening it", async () => {
    const tool = createWatchEventsTool(toolContext(), GITHUB_EVENTS);

    await expect(
      tool.execute!(
        {
          identifier: "getsentry/junior#1",
          namespace: "github",
          resource_type: "pull_request",
          label: "GitHub PR #1",
          events: ["pull_request.checks.failed"],
          intent: "Report failed checks.",
          ttl_ms: 31 * 24 * 60 * 60 * 1000,
        },
        {},
      ),
    ).rejects.toThrow("Watches cannot exceed 30 days");
    await expect(storedWatches()).resolves.toEqual([]);
  });
});
