import type { AppContext } from "@/app/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindAgentTools } from "@/chat/agent/tools";
import type { AgentRun } from "@/chat/agent/types";
import {
  promptModeTurnTools,
  turnBehavior,
} from "@/conversations/kind-behavior";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import {
  createEventSource,
  createLocalSource,
  createSlackSource,
  defineJuniorPlugin,
} from "@sentry/junior-plugin-api";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import { readSlackActionToken } from "@/chat/slack/action-token";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;
const noopSandbox = {} as any;
const actionToken = readSlackActionToken({
  raw: { action_token: "action-123" },
});
if (!actionToken) {
  throw new Error("test action token did not parse");
}
const noopEgress = {
  async fetch() {
    return new Response("ok");
  },
};

function eventPlugin() {
  return defineJuniorPlugin({
    manifest: {
      name: "events-test",
      displayName: "Events test",
      description: "Publishes test events",
    },
    events: {
      resourceTypes: [{ type: "issue", supportedEvents: ["issue.closed"] }],
      events: { "issue.closed": { reach: "resource" } },
    },
  });
}

function ctx(
  app: AppContext,
): Extract<ToolRuntimeContext, { source: { kind: "local" } }>;
function ctx(
  app: AppContext,
  channelId: string,
  sourceVisibility?: "private" | "public",
): Extract<ToolRuntimeContext, { source: { kind: "slack" } }>;
function ctx(
  app: AppContext,
  channelId?: string,
  sourceVisibility?: "private" | "public",
): ToolRuntimeContext {
  if (!channelId) {
    return {
      app,
      turnTools: rootTurnTools,
      conversationId: "local:test:tool-registration",
      destination: {
        platform: "local" as const,
        conversationId: "local:test:tool-registration",
      },
      egress: noopEgress,
      source: createLocalSource("local:test:tool-registration"),
      workspace: noopSandbox,
    };
  }

  return {
    app,
    turnTools: rootTurnTools,
    conversationId: `slack:${channelId}:1700000000.100000`,
    conversationPrivacy:
      sourceVisibility ?? (channelId.startsWith("C") ? "public" : "private"),
    slackActionToken: actionToken,
    destination: {
      platform: "slack" as const,
      teamId: "T123",
      channelId,
    },
    source: createSlackSource({
      teamId: "T123",
      channelId,
      visibility:
        sourceVisibility ?? (channelId.startsWith("C") ? "public" : "private"),
    }),
    location: {
      id: `location:T123:${channelId}`,
      provider: "slack",
      teamId: "T123",
      channelId,
      threadTs: "1700000000.100000",
    },
    egress: noopEgress,
    workspace: noopSandbox,
  };
}

describe("Slack tool registration", () => {
  const testApp = useAppContext();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists only plugins that can verify or search identity accounts", () => {
    const app = createTestAppContext({
      plugins: [
        eventPlugin(),
        defineJuniorPlugin({
          manifest: {
            name: "identity-test",
            displayName: "Identity test",
            description: "Verifies test accounts",
          },
          hooks: {
            resolveOAuthAccount: () => ({ id: "account-1" }),
          },
        }),
        defineJuniorPlugin({
          manifest: {
            name: "search-test",
            displayName: "Search test",
            description: "Searches test accounts",
          },
          hooks: {
            searchUsers: () => [],
          },
        }),
      ],
    });

    const tools = createTools([], {}, ctx(app, "D12345"), {
      toolState: createToolState(),
    });
    expect(tools["userLookup"]?.inputSchema).toMatchObject({
      properties: {
        provider: { enum: ["slack", "identity-test", "search-test"] },
      },
    });
  });

  it("registers thread sendFiles and channel history in DM context", () => {
    const tools = createTools([], {}, ctx(testApp(), "D12345"), {
      toolState: createToolState(),
    });

    expect(tools).toHaveProperty("sendFiles");
    const sendFilesTool = tools["sendFiles"];
    if (!sendFilesTool) {
      throw new Error("sendFiles tool missing");
    }
    expect(sendFilesTool.inputSchema).not.toHaveProperty("properties.target");
    expect(sendFilesTool.inputSchema).toMatchObject({
      required: expect.arrayContaining(["files"]),
    });
    expect(tools).not.toHaveProperty("attachFile");
    expect(tools).toHaveProperty("slackChannelListMessages");
    expect(tools).toHaveProperty("addReaction");
    expect(tools).toHaveProperty("slackCanvasCreate");
    expect(tools).not.toHaveProperty("searchConversationMessages");
    expect(tools).toHaveProperty("searchConversationEvents");
    expect(tools["searchConversationEvents"]?.exposure).toBe("deferred");
    expect(tools["searchConversationEvents"]?.source?.id).toBe("conversations");
  });

  it("registers channel-scope tools in shared channel context", () => {
    const tools = createTools([], {}, ctx(testApp(), "C12345"), {
      toolState: createToolState(),
    });

    expect(tools).toHaveProperty("sendFiles");
    expect(tools).not.toHaveProperty("attachFile");
    expect(tools).toHaveProperty("slackChannelListMessages");
    expect(tools).toHaveProperty("slackPublicSearch");
    expect(tools).toHaveProperty("addReaction");
    expect(tools).toHaveProperty("slackCanvasCreate");
    expect(tools).toHaveProperty("searchConversationMessages");
    expect(tools).toHaveProperty("searchConversationEvents");
    expect(tools).toHaveProperty("stopWatchingResources");
    expect(tools).toHaveProperty("listWatches");
    expect(tools["searchConversationMessages"]?.exposure).toBe("deferred");
    expect(tools["searchConversationMessages"]?.source?.id).toBe(
      "conversations",
    );
    expect(tools["listAgents"]?.exposure).toBe("deferred");
    expect(tools["listAgents"]?.source?.id).toBe("agents");
    expect(tools["listAgents"]?.inputSchema["properties"]).toHaveProperty(
      "query",
    );
    expect(tools["searchConversationEvents"]?.exposure).toBe("deferred");
    expect(tools["searchConversationEvents"]?.source?.id).toBe("conversations");
    expect(tools["stopWatchingResources"]?.exposure).toBe("deferred");
    expect(tools["listWatches"]?.exposure).toBe("deferred");
  });

  // The Slack tools that write only to a target that the call names, such
  // as a canvas or a list by ID. They never post to the Turn's Location, so
  // a child keeps them. A new Slack write tool fails here until it is one.
  const NAMED_TARGET_SLACK_WRITES = [
    "slackCanvasEdit",
    "slackCanvasWrite",
    "slackChannelJoin",
    "slackListAddItems",
    "slackListCreate",
    "slackListUpdateItem",
  ];
  const slackWrites = (tools: ReturnType<typeof createTools>) =>
    Object.entries(tools)
      .filter(
        ([, tool]) =>
          tool.source?.id === "slack" &&
          tool.annotations?.readOnlyHint === false,
      )
      .map(([name]) => name)
      .sort();

  it.each([
    { kind: "task", personInput: false, mode: "child_agent" },
    { kind: "thread", personInput: false, mode: "thread" },
    { kind: "thread", personInput: true, mode: "thread" },
  ] as const)(
    "lists a $kind child's root's Slack tools and disables the ones that post to its Location (person: $personInput)",
    ({ kind, personInput, mode }) => {
      const root = createTools(
        [],
        {},
        {
          ...ctx(testApp(), "C12345"),
          attachmentStorage: createMemoryAttachmentStorage(),
        },
        { toolState: createToolState() },
      );
      const child = createTools(
        [],
        {},
        {
          ...ctx(testApp(), "C12345"),
          attachmentStorage: createMemoryAttachmentStorage(),
          parentConversationId: "slack:C12345:1700000000.100000",
          turnTools: turnBehavior({ kind, hasParent: true, personInput }).tools,
          listedTools: promptModeTurnTools(mode),
        },
        { toolState: createToolState() },
      );

      for (const read of [
        "slackThreadRead",
        "slackChannelListMessages",
        "userLookup",
      ]) {
        expect(child).toHaveProperty(read);
      }
      expect(slackWrites(root)).toEqual(
        [
          ...NAMED_TARGET_SLACK_WRITES,
          "addReaction",
          "slackCanvasCreate",
        ].sort(),
      );
      // A fork child sends its root's tools, so it reads the root's prompt
      // cache. Its sendFiles keeps the files in its own Conversation.
      expect(slackWrites(child)).toEqual(slackWrites(root));
      expect(child["sendFiles"]?.description).toBe(
        root["sendFiles"]?.description,
      );
      expect(root["slackCanvasCreate"]?.disabledReason).toBeUndefined();
      for (const post of ["addReaction", "slackCanvasCreate"]) {
        expect(child[post]?.disabledReason).toBe(
          "This Turn answers in its Conversation and posts nothing to Slack.",
        );
      }
    },
  );

  it("still registers public search without an action token", () => {
    const context = ctx(testApp(), "C12345");
    delete context.slackActionToken;
    const tools = createTools([], {}, context, {
      toolState: createToolState(),
    });

    expect(tools).toHaveProperty("slackPublicSearch");
    expect(tools).toHaveProperty("slackChannelJoin");
  });

  it("does not register message search for a private Conversation", () => {
    const tools = createTools([], {}, ctx(testApp(), "C12345", "private"), {
      toolState: createToolState(),
    });

    expect(tools).not.toHaveProperty("searchConversationMessages");
    expect(tools).toHaveProperty("listAgents");
  });

  it("registers Conversation search outside Slack", () => {
    const tools = createTools(
      [],
      {},
      { ...ctx(testApp()), conversationPrivacy: "public" },
      { toolState: createToolState() },
    );

    expect(tools).toHaveProperty("listAgents");
    expect(tools).not.toHaveProperty("searchConversationMessages");
  });

  it("registers tools when runtime channel ids are Junior Slack references", () => {
    const tools = createTools([], {}, ctx(testApp(), "slack:C12345"), {
      toolState: createToolState(),
    });

    expect(tools).toHaveProperty("sendFiles");
    expect(tools).toHaveProperty("slackChannelListMessages");
    expect(tools).toHaveProperty("addReaction");
    expect(tools).toHaveProperty("slackCanvasCreate");
  });

  it("keeps active-conversation sendFiles outside interactive Slack turns", () => {
    const tools = createTools(
      [],
      {},
      {
        ...ctx(testApp(), "C12345"),
        surface: "api",
      },
      { toolState: createToolState() },
    );

    expect(tools).toHaveProperty("sendFiles");
    expect(tools).toHaveProperty("slackChannelListMessages");
    expect(tools).toHaveProperty("slackThreadRead");
  });

  it("registers the same tools for every Turn origin in a Slack Conversation", () => {
    const app = createTestAppContext({ plugins: [eventPlugin()] });
    const slackActor = {
      platform: "slack" as const,
      teamId: "T123",
      userId: "U123",
    };
    const messageTurn = createTools(
      [],
      {},
      {
        ...ctx(app, "C12345"),
        actor: slackActor,
      },
      { toolState: createToolState() },
    );
    // The provider caches tools first. Every origin must send the same list,
    // or the next Turn writes the whole Conversation to the cache again.
    const modelView = (tools: ReturnType<typeof createTools>) =>
      JSON.stringify(
        Object.entries(tools).map(([name, tool]) => [
          name,
          tool.description,
          tool.inputSchema,
        ]),
      );
    const otherTurns = [
      {
        actor: { platform: "system" as const, name: "scheduler" },
        source: { kind: "scheduled_automation" as const },
      },
      {
        actor: { platform: "system" as const, name: "event" },
        source: createEventSource({
          eventKey: "event-1",
          eventType: "issue.closed",
          identifier: "issue-1",
          namespace: "events-test",
        }),
      },
      {
        actor: slackActor,
        source: { kind: "parent_message" as const },
      },
    ];

    for (const turn of otherTurns) {
      const tools = createTools(
        [],
        {},
        {
          ...ctx(app, "C12345"),
          ...turn,
          slackActionToken: undefined,
        },
        { toolState: createToolState() },
      );
      expect(modelView(tools)).toBe(modelView(messageTurn));
      expect(tools["createAutomation"]?.disabledReason).toBeDefined();
      expect(tools["addReaction"]?.disabledReason).toBeDefined();
      expect(tools["askUserQuestion"]?.disabledReason).toBeUndefined();
    }
    expect(messageTurn["createAutomation"]?.disabledReason).toBeUndefined();
    expect(messageTurn).toHaveProperty("loadSkill");
    expect(messageTurn).toHaveProperty("slackPublicSearch");
    expect(messageTurn).toHaveProperty("addReaction");
    expect(
      Object.keys(messageTurn).filter((name) => /Automation/.test(name)),
    ).toEqual([
      "createAutomation",
      "searchAutomations",
      "updateAutomation",
      "deleteAutomation",
      "runAutomationNow",
      "listAutomationRuns",
      "listAutomationVersions",
      "activateAutomationVersion",
    ]);
  });

  it("registers delivery tools from assistant context channel in DM turns", () => {
    const tools = createTools(
      [],
      {},
      {
        ...ctx(testApp(), "D12345"),
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: "C12345",
        },
      },
      { toolState: createToolState() },
    );

    expect(tools).toHaveProperty("sendFiles");
    expect(tools).toHaveProperty("slackChannelListMessages");
    expect(tools).toHaveProperty("addReaction");
    expect(tools).toHaveProperty("slackCanvasCreate");
  });

  it("does not register canvas create when channel context is unavailable", () => {
    const tools = createTools([], {}, ctx(testApp()), {
      toolState: createToolState(),
    });

    expect(tools).not.toHaveProperty("slackCanvasCreate");
    expect(tools).not.toHaveProperty("slackCanvasRead");
    expect(tools).not.toHaveProperty("sendFiles");
    expect(tools).not.toHaveProperty("slackChannelListMessages");
    expect(tools).not.toHaveProperty("addReaction");
  });

  it("loads the tool that asks a person in every root Turn", () => {
    const tools = createTools([], {}, ctx(testApp()), {
      toolState: createToolState(),
    });
    expect(tools["askUserQuestion"]?.exposure).not.toBe("deferred");
    expect(tools["askUserQuestion"]?.disabledReason).toBeUndefined();

    // A child agent reports the need to its parent.
    const childTools = createTools(
      [],
      {},
      {
        ...ctx(testApp(), "C12345"),
        parentConversationId: "slack:C12345:1700000000.000",
        turnTools: turnBehavior({
          kind: "task",
          hasParent: true,
          personInput: false,
        }).tools,
      },
      { toolState: createToolState() },
    );
    expect(childTools["askUserQuestion"]?.disabledReason).toContain(
      "reportBlocked",
    );
  });

  it("does not register Slack tools for local destinations", () => {
    const tools = createTools(
      [],
      {},
      {
        app: testApp(),
        turnTools: rootTurnTools,
        conversationId: "local:test:run-test",
        destination: {
          platform: "local",
          conversationId: "local:test:run-test",
        },
        egress: noopEgress,
        source: createLocalSource("local:test:run-test"),
        workspace: noopSandbox,
      },
      { toolState: createToolState() },
    );

    expect(
      Object.keys(tools).filter((name) => name.startsWith("slack")),
    ).toEqual([]);
    // Automation tools are not Slack tools. This Turn has no person, so they
    // are disabled.
    expect(tools["createAutomation"]?.disabledReason).toBeDefined();
    expect(tools["runAutomationNow"]?.disabledReason).toBeDefined();
    expect(tools).not.toHaveProperty("attachFile");
    expect(tools).toHaveProperty("stopWatchingResources");
    expect(tools).toHaveProperty("searchConversationEvents");
  });

  it("registers image generation only when file storage is available", () => {
    expect(
      createTools([], {}, ctx(testApp()), { toolState: createToolState() }),
    ).not.toHaveProperty("imageGenerate");

    const tools = createTools(
      [],
      {
        writeGeneratedFiles: async () => [],
      },
      ctx(testApp()),
      { toolState: createToolState() },
    );

    expect(tools).toHaveProperty("imageGenerate");
  });
});

describe("agent tool binding", () => {
  afterEach(async () => {
    // Restore the default maxAgentDepth, 2.
    await createTestApp();
  });

  // Binding reads only the Run's environment, the Turn's agent tools and
  // maxAgentDepth, so a child gets the same tools on every path.
  function agentRun() {
    const spawnAgent = vi.fn();
    const messageAgent = vi.fn();
    const environment = {
      bindSpawnAgent: vi.fn(() => spawnAgent),
      bindMessageAgent: vi.fn(() => messageAgent),
    };
    return {
      environment,
      messageAgent,
      run: {
        conversationId: "local:agent-tools",
        turnId: "turn-agent-tools",
        instruction: { text: "hello" },
        source: createLocalSource("local:agent-tools"),
        destination: { platform: "local", conversationId: "local:agent-tools" },
        environment,
      } satisfies AgentRun,
      spawnAgent,
    };
  }

  // A root always spawns. A child spawns only when maxAgentDepth is above 0,
  // and it can always message its parent. A root's messageAgent rejects
  // `parent` when it is called, as the root has no parent agent.
  it.each([
    { agents: "children", maxAgentDepth: 0, spawns: true },
    { agents: "children_and_parent", maxAgentDepth: 0, spawns: false },
    { agents: "children_and_parent", maxAgentDepth: 1, spawns: true },
  ] as const)(
    "binds spawnAgent for $agents with maxAgentDepth $maxAgentDepth: $spawns",
    async ({ agents, maxAgentDepth, spawns }) => {
      const created = await createTestApp({ limits: { maxAgentDepth } });
      const { environment, messageAgent, run, spawnAgent } = agentRun();

      expect(
        bindAgentTools(run, agents, created.context.config.bot.maxAgentDepth),
      ).toEqual(spawns ? { spawnAgent, messageAgent } : { messageAgent });
      expect(environment.bindMessageAgent).toHaveBeenCalledWith(run, agents);
    },
  );
});
