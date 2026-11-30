import { getAppContext } from "@/app/context";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventCatalogEntry } from "@/chat/events/catalog";
import { planToolExposure } from "@/chat/tool-exposure";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

const { createSubscription } = vi.hoisted(() => ({
  createSubscription: vi.fn(),
}));

vi.mock("@/chat/events/store", () => ({
  createWatch: createSubscription,
}));

import { createListWatchesTool } from "@/chat/tools/list-watches";
import { createSearchEventTypesTool } from "@/chat/tools/search-event-types";
import { createStopWatchingResourcesTool } from "@/chat/tools/stop-watches";
import { createWatchEventsTool } from "@/chat/tools/watch-events";
import { createWatchTimerTool } from "@/chat/tools/watch-timer";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

function toolContext(): ToolRuntimeContext {
  return {
    app: getAppContext(),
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
  beforeEach(() => {
    createSubscription.mockReset();
    createSubscription.mockResolvedValue({
      id: "subscription-1",
      status: "active",
      identifier: "getsentry/junior#1",
      events: [
        "pull_request.checks.failed",
        "pull_request.review.changes_requested",
      ],
      expiresAtMs: 1_800_000_000_000,
    });
  });

  it("returns the inverse action after creating a resource watch", async () => {
    const tool = createWatchEventsTool(toolContext(), GITHUB_EVENTS);

    await expect(
      tool.execute!(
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
      ),
    ).resolves.toMatchObject({
      subscription_status: "active",
      expires_at: "2027-01-15T08:00:00.000Z",
      stop_watching: {
        execution_tool: "executeTool",
        execution_example: {
          tool_name: "stopWatchingResources",
          arguments: { id: "subscription-1" },
        },
      },
    });
    expect(createSubscription).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        conversationId: "slack:C123:1712345.0001",
        identifier: "getsentry/junior#1",
      }),
    );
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

    expect(createSubscription).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        conversationId: "agent:deadbeefcafebabe",
      }),
    );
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
    expect(createSubscription).not.toHaveBeenCalled();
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
    expect(createSubscription).not.toHaveBeenCalled();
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
    expect(createSubscription).not.toHaveBeenCalled();
  });
});
