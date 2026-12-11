import type { AppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { turnBehavior } from "@/conversations/kind-behavior";
import {
  createLocalSource,
  createSlackSource,
  createWebSource,
  definePromptContext,
  definePluginTool,
  defineJuniorPlugin,
  pluginToolOutputSchema,
  EVENT_SUMMARY_MAX_LENGTH,
  EVENT_TEXT_MAX_LENGTH,
  type Event,
  type ToolExposure,
  type ToolRegistrationHookContext,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { describe, expect, it, vi } from "vitest";
import { patchConfig } from "../../fixtures/config";
import { useLogRecords } from "../../fixtures/logging";

const records = useLogRecords();

function expectWarning(eventName: string, attributes: Record<string, unknown>) {
  expect(records).toContainEqual(
    expect.objectContaining({
      eventName,
      level: "warn",
      attributes: expect.objectContaining(attributes),
    }),
  );
}

import {
  applyPluginFormatMarkdown,
  getPluginUserPromptContributions,
} from "@/chat/plugins/hooks/prompt";
import {
  getPluginOperationalReports,
  getPluginProfileReports,
} from "@/chat/plugins/hooks/reports";
import {
  getPluginApiRoutes,
  getPluginRoutes,
  getPluginSlackConversationLink,
} from "@/chat/plugins/hooks/routes";
import { createPluginHookRunner } from "@/chat/plugins/hooks/runner";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { getPluginSystemPromptContributions } from "@/chat/plugins/system-prompt-hook";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import { PluginToolDeniedError } from "@/chat/tool-support/plugin-tool-denied-error";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type {
  SandboxCommandInput,
  SandboxSession,
} from "@/chat/sandbox/workspace";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";
import { juniorWorkspaceRepos, juniorWorkspaces } from "@/db/schema";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const demoToolResultSchema = pluginToolOutputSchema.extend({
  message: z.string(),
});

function demoPluginTool(description = "Demo tool", exposure?: ToolExposure) {
  return definePluginTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    },
    guardian: async () => ({ target: description, audience: "internal" }),
    description,
    exposure,
    inputSchema: z.object({}),
    outputSchema: demoToolResultSchema,
    execute: () => ({ message: "done" }),
  });
}

const TEST_ACTOR = {
  platform: "slack",
  teamId: "T123",
  userId: "U123",
} as const;

const LOCAL_DESTINATION = {
  platform: "local",
  conversationId: "local:test:agent-hooks",
} as const;
const LOCAL_SOURCE = createLocalSource(LOCAL_DESTINATION.conversationId);
const TEST_EGRESS = {
  async fetch() {
    return new Response("ok");
  },
};

const dispatchForIdentity = async () => ({ status: "not_linked" as const });

const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "DDM",
} as const;
const SLACK_SOURCE = createSlackSource({
  teamId: SLACK_DESTINATION.teamId,
  channelId: SLACK_DESTINATION.channelId,
  visibility: "private",
});

class PrototypeTool {
  annotations = {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  };
  description = "Prototype tool";
  inputSchema = z.toJSONSchema(z.object({}));
  outputSchema = z.toJSONSchema(demoToolResultSchema);

  execute() {
    return { message: "done" };
  }
}

function slackSource(channelId: string) {
  return createSlackSource({
    teamId: "T123",
    channelId,

    visibility: "private",
  });
}

function fakeSandbox(
  writes: Array<{ content: string | Uint8Array; path: string }>,
): SandboxSession {
  return {
    sandboxId: "sandbox-agent-hooks",
    sessionId: "session-agent-hooks",
    keepsFilesAcrossSessions: false,
    startedAtMs: Date.now(),
    fs: {
      async readFile() {
        return "";
      },
      async writeFile() {},
      async readdir() {
        return [];
      },
      async stat() {
        return { isDirectory: () => false };
      },
    },
    async extendTimeout() {},
    async mkDir() {},
    async readFileToBuffer() {
      return null;
    },
    async runCommand() {
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
      };
    },
    async snapshot() {
      return { snapshotId: "snapshot-agent-hooks" };
    },
    async stop() {},
    async update() {},
    async writeFiles(files) {
      writes.push(
        ...files.map((file) => ({
          path: file.path,
          content: file.content,
        })),
      );
    },
  };
}

/** Operational reports of the test plugins, without the core Memory report. */
async function testPluginReports(app: AppContext) {
  const reports = await getPluginOperationalReports(app, 123);
  return reports.filter((report) => report.pluginName !== "memory");
}

/** These routes send no Message, so they never take the queue. */
function unusedQueue(): never {
  throw new Error("unexpected conversation work queue");
}

describe("agent plugin hooks", () => {
  it("accepts Slack source visibility from the runtime boundary", () => {
    expect(
      createSlackSource({
        teamId: "T123",
        channelId: "C123",
        visibility: "public",
        threadTs: "1718800000.000000",
      }).visibility,
    ).toBe("public");
    // Without a signal, C-prefixed channels fail closed to private.
    expect(
      createSlackSource({
        teamId: "T123",
        channelId: "C123",
        threadTs: "1718800000.000000",

        visibility: "private",
      }).visibility,
    ).toBe("private");
    expect(
      createSlackSource({
        teamId: "T123",
        channelId: "D123",
        threadTs: "1718800000.000000",

        visibility: "private",
      }).visibility,
    ).toBe("private");
    expect(
      createSlackSource({
        teamId: "T123",
        channelId: "G123",
        threadTs: "1718800000.000000",

        visibility: "private",
      }).visibility,
    ).toBe("private");
  });

  it("applies formatMarkdown transforms and fails open on plugin errors", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "a-demo",
            displayName: "A Demo",
            description: "A demo",
          },
          hooks: {
            formatMarkdown({ text }) {
              return text.replaceAll("alpha", "beta");
            },
          },
        }),
        defineJuniorPlugin({
          manifest: {
            name: "z-demo",
            displayName: "Z Demo",
            description: "Z demo",
          },
          hooks: {
            formatMarkdown() {
              throw new Error("boom");
            },
          },
        }),
      ],
    });
    expect(applyPluginFormatMarkdown(builtApp, "alpha one")).toBe("beta one");
    expectWarning("plugin.format_markdown.hook.failed", {
      "app.plugin.name": "z-demo",
    });
  });

  it("collects system prompt contributions in plugin name order", async () => {
    const plugins = [
      defineJuniorPlugin({
        manifest: {
          name: "z-demo",
          displayName: "Z Demo",
          description: "Z demo",
        },
        hooks: {
          systemPrompt(ctx) {
            expect(Object.keys(ctx).sort()).toEqual([
              "log",
              "platform",
              "plugin",
            ]);
            expect(ctx).toMatchObject({
              plugin: { name: "z-demo" },
              platform: "local",
            });
            return [{ text: "Z contribution" }];
          },
        },
      }),
      defineJuniorPlugin({
        manifest: {
          name: "a-demo",
          displayName: "A Demo",
          description: "A demo",
        },
        hooks: {
          systemPrompt() {
            return [{ text: "A contribution" }];
          },
        },
      }),
    ];
    await expect(
      getPluginSystemPromptContributions(plugins, "local"),
    ).resolves.toEqual([
      { id: "systemPrompt:0", pluginName: "a-demo", text: "A contribution" },
      { id: "systemPrompt:0", pluginName: "z-demo", text: "Z contribution" },
    ]);
  });

  it("names the plugin whose system prompt messages are malformed", async () => {
    const plugins = [
      defineJuniorPlugin({
        manifest: {
          name: "agent-demo",
          displayName: "Agent Demo",
          description: "Agent demo",
        },
        hooks: {
          systemPrompt() {
            return [{ text: "" }];
          },
        },
      }),
    ];
    await expect(
      getPluginSystemPromptContributions(plugins, "local"),
    ).rejects.toThrow(
      'Plugin "agent-demo" systemPrompt hook failed for local: invalid guidance',
    );
  });

  it("collects user prompt messages from configured plugins", async () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            async userPrompt(ctx) {
              expect(ctx.actor).toBeUndefined();
              expect(ctx.source).toEqual(LOCAL_SOURCE);
              expect(ctx.text).toBe("remember this");
              expect(ctx).toHaveProperty("embedder");
              expect(ctx).toHaveProperty("model");
              expect(ctx).toHaveProperty("reranker");
              return [{ text: "remembered context" }];
            },
          },
        }),
      ],
    });
    await expect(
      getPluginUserPromptContributions(builtApp, {
        context: {
          app: builtApp,
          conversationId: "conversation-1",
          source: LOCAL_SOURCE,
          destination: LOCAL_DESTINATION,
          userText: "remember this",
        },
      }),
    ).resolves.toEqual([
      {
        id: "userPrompt:0",
        pluginName: "agent-demo",
        text: "remembered context",
      },
    ]);
  });

  it("keeps web actors and Slack destinations for dashboard continues", async () => {
    const webActor = {
      platform: "web" as const,
      userId: "dashboard:alice",
      email: "alice@example.com",
    };
    const slackDestination = {
      platform: "slack" as const,
      teamId: "T123",
      channelId: "C123",
    };
    const webSource = createWebSource("slack:C123:1712345.0001", "public");
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            async userPrompt(ctx) {
              expect(ctx.actor).toEqual(webActor);
              expect(ctx.destination).toEqual(slackDestination);
              expect(ctx.source).toEqual(webSource);
              return [{ text: "web continue context" }];
            },
          },
        }),
      ],
    });
    await expect(
      getPluginUserPromptContributions(builtApp, {
        context: {
          app: builtApp,
          conversationId: "slack:C123:1712345.0001",
          actor: webActor,
          destination: slackDestination,
          source: webSource,
          userText: "continue from the dashboard",
        },
      }),
    ).resolves.toEqual([
      {
        id: "userPrompt:0",
        pluginName: "agent-demo",
        text: "web continue context",
      },
    ]);
  });

  it("renders and retains typed user prompt context", async () => {
    const recall = definePromptContext({
      kind: "recall",
      version: 1,
      schema: z.object({
        memories: z.array(z.object({ id: z.string(), content: z.string() })),
      }),
      renderPrompt: ({ memories }) =>
        memories.map((memory) => memory.content).join("\n"),
    });
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "notes",
            displayName: "Notes",
            description: "Notes",
          },
          hooks: {
            userPrompt() {
              return [
                recall({
                  memories: [{ id: "memory-1", content: "Use pnpm." }],
                }),
              ];
            },
          },
        }),
      ],
    });
    await expect(
      getPluginUserPromptContributions(builtApp, {
        context: {
          app: builtApp,
          conversationId: "conversation-1",
          source: LOCAL_SOURCE,
          destination: LOCAL_DESTINATION,
          userText: "hello",
        },
      }),
    ).resolves.toEqual([
      {
        id: "userPrompt:0",
        pluginName: "notes",
        text: "Use pnpm.",
        context: {
          content: {
            memories: [{ id: "memory-1", content: "Use pnpm." }],
          },
          kind: "recall",
          loadedAtMs: expect.any(Number),
          pluginName: "notes",
          version: 1,
        },
      },
    ]);
  });

  it("omits invalid user prompt messages", async () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            userPrompt() {
              return [{ text: "" }];
            },
          },
        }),
      ],
    });
    await expect(
      getPluginUserPromptContributions(builtApp, {
        context: {
          app: builtApp,
          conversationId: "conversation-1",
          source: LOCAL_SOURCE,
          destination: LOCAL_DESTINATION,
          userText: "hello",
        },
      }),
    ).resolves.toEqual([]);
  });

  it("omits empty user prompt message arrays", async () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            userPrompt() {
              return [];
            },
          },
        }),
      ],
    });
    await expect(
      getPluginUserPromptContributions(builtApp, {
        context: {
          app: builtApp,
          conversationId: "conversation-1",
          source: LOCAL_SOURCE,
          destination: LOCAL_DESTINATION,
          userText: "hello",
        },
      }),
    ).resolves.toEqual([]);
  });

  it("omits plugin contributions that exceed the aggregate prompt budget", async () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            userPrompt() {
              return [{ text: "x".repeat(8_000) }, { text: "y".repeat(8_000) }];
            },
          },
        }),
        defineJuniorPlugin({
          manifest: {
            name: "overflow-demo",
            displayName: "Overflow Demo",
            description: "Overflow demo",
          },
          hooks: {
            userPrompt() {
              return [{ text: "z" }];
            },
          },
        }),
      ],
    });
    await expect(
      getPluginUserPromptContributions(builtApp, {
        context: {
          app: builtApp,
          conversationId: "conversation-1",
          source: LOCAL_SOURCE,
          destination: LOCAL_DESTINATION,
          userText: "hello",
        },
      }),
    ).resolves.toEqual([
      {
        id: "userPrompt:0",
        pluginName: "agent-demo",
        text: "x".repeat(8_000),
      },
      {
        id: "userPrompt:1",
        pluginName: "agent-demo",
        text: "y".repeat(8_000),
      },
      {
        id: "userPrompt:0",
        pluginName: "overflow-demo",
        text: "The context of this plugin could not load for this Turn.",
      },
    ]);
  });

  it("collects turn-scoped tools from configured plugins", async () => {
    const identity = {
      id: "identity-1",
      provider: "slack",
      providerSubjectId: TEST_ACTOR.userId,
      providerTenantId: TEST_ACTOR.teamId,
    };
    const user = {
      email: "person@example.com",
      id: "user-1",
      identities: [identity],
    };
    let resolveActor:
      | ToolRegistrationHookContext["users"]["resolveActor"]
      | undefined;
    let disabled: Record<string, string> = { writeTool: "Read-only Turn." };
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          events: {
            resourceTypes: [
              { type: "demo", supportedEvents: ["demo.completed"] },
            ],
            events: { "demo.completed": { reach: "resource" } },
          },
          hooks: {
            tools() {
              return {
                demoTool: demoPluginTool("Demo tool"),
                // Only a core registration can skip review.
                writeTool: {
                  ...demoPluginTool("Write tool"),
                  approvalMode: "approve",
                },
              };
            },
            disabledTools(ctx) {
              expect(ctx.actor).toEqual(TEST_ACTOR);
              expect(ctx.events.canSubscribe).toBe(true);
              resolveActor = ctx.users.resolveActor;
              return disabled;
            },
          },
        }),
      ],
    });
    const context = {
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: "slack:DDM:1712345.0001",
      destination: SLACK_DESTINATION,
      actor: TEST_ACTOR,
      egress: TEST_EGRESS,
      resolveActorIdentity: async () => ({ identity, user }),
      source: SLACK_SOURCE,
      workspace: {} as any,
    };
    const tools = getPluginTools(context);

    await expect(resolveActor?.()).resolves.toEqual({ identity, user });
    expect(tools).toHaveProperty("agentDemo_demoTool");
    expect(tools["demoTool"]).toBeUndefined();
    expect(tools["agentDemo_demoTool"]?.identity).toEqual({
      id: "agent-demo.demoTool",
      name: "demoTool",
      plugin: "agent-demo",
    });
    expect(tools["agentDemo_demoTool"]?.source).toEqual({
      id: "agent-demo",
      description: "Agent demo",
    });
    expect(tools["agentDemo_demoTool"]?.approvalMode).toBe("auto");
    expect(tools["agentDemo_writeTool"]?.approvalMode).toBe("auto");
    expect(tools["todos_updateTodos"]?.approvalMode).toBe("approve");
    expect(await tools["agentDemo_demoTool"]?.guardian?.({})).toEqual({
      target: { ref: "Demo tool", audience: "internal" },
    });
    expect(tools["agentDemo_demoTool"]?.disabledReason).toBeUndefined();
    expect(tools["agentDemo_writeTool"]?.disabledReason).toBe(
      "Read-only Turn.",
    );

    disabled = { missingTool: "No tool." };
    expect(() => getPluginTools(context)).toThrow(
      'Plugin "agent-demo" disabled unknown tool "missingTool"',
    );
  });

  it.each([
    {
      name: "allows watch hints while plugin events are enabled",
      enabled: true,
    },
    {
      name: "withholds watch hints while plugin events are disabled",
      enabled: false,
    },
  ])("$name", ({ enabled }) => {
    const webActor = {
      platform: "web" as const,
      userId: "dashboard:alice",
      email: "alice@example.com",
    };
    const webSource = createWebSource("local:web:dashboard-1", "public");
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          events: {
            resourceTypes: [
              { type: "demo", supportedEvents: ["demo.completed"] },
            ],
            events: { "demo.completed": { reach: "resource" } },
            isEnabled: () => enabled,
          },
          hooks: {
            tools() {
              return {
                demoTool: demoPluginTool("Demo tool"),
              };
            },
            disabledTools(ctx) {
              expect(ctx.events.canSubscribe).toBe(enabled);
              return {};
            },
          },
        }),
      ],
    });
    const tools = getPluginTools({
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: "local:web:dashboard-1",
      destination: LOCAL_DESTINATION,
      actor: webActor,
      egress: TEST_EGRESS,
      source: webSource,
      workspace: {} as any,
    });

    expect(tools).toHaveProperty("agentDemo_demoTool");
  });

  it("warns when a plugin tool omits behavioral annotations", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            tools() {
              return {
                demoTool: definePluginTool({
                  description: "Demo tool",
                  inputSchema: z.object({}),
                  outputSchema: demoToolResultSchema,
                  execute: () => ({ message: "done" }),
                }),
              };
            },
          },
        }),
      ],
    });
    getPluginTools({
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: "slack:DDM:1712345.0001",
      destination: SLACK_DESTINATION,
      actor: TEST_ACTOR,
      egress: TEST_EGRESS,
      source: SLACK_SOURCE,
      workspace: {} as any,
    });

    expectWarning("plugin.tool_annotations.missing", {
      "app.plugin.name": "agent-demo",
      "gen_ai.tool.name": "demoTool",
      "app.tool.missing_annotations":
        "destructiveHint,idempotentHint,openWorldHint,readOnlyHint",
    });
  });

  it("preserves plugin tool methods while adding internal identity", async () => {
    const prototypeTool = new PrototypeTool();
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            tools() {
              return {
                prototypeTool,
              };
            },
            disabledTools(ctx) {
              expect(ctx.events.canSubscribe).toBe(false);
              return {};
            },
          },
        }),
      ],
    });
    const tools = getPluginTools({
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: LOCAL_DESTINATION.conversationId,
      destination: LOCAL_DESTINATION,
      egress: TEST_EGRESS,
      source: LOCAL_SOURCE,
      workspace: {} as any,
    });

    expect(tools["agentDemo_prototypeTool"]?.description).toBe(
      "Prototype tool",
    );
    expect(tools["prototypeTool"]).toBeUndefined();
    expect(tools["agentDemo_prototypeTool"]?.approvalMode).toBe("auto");
    expect(tools["agentDemo_prototypeTool"]?.identity).toEqual({
      id: "agent-demo.prototypeTool",
      name: "prototypeTool",
      plugin: "agent-demo",
    });
    expect(tools["agentDemo_prototypeTool"]?.source).toEqual({
      id: "agent-demo",
      description: "Agent demo",
    });
    const prototypeResult = (await tools["agentDemo_prototypeTool"]?.execute?.(
      {},
      {},
    )) as ReturnType<PrototypeTool["execute"]> | undefined;
    expect(prototypeResult).toEqual({
      message: "done",
    });
  });

  it("normalizes hyphen edge cases in plugin tool namespaces", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent--demo-",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            tools() {
              return {
                demoTool: demoPluginTool(),
              };
            },
          },
        }),
      ],
    });
    const tools = getPluginTools({
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: LOCAL_DESTINATION.conversationId,
      destination: LOCAL_DESTINATION,
      egress: TEST_EGRESS,
      source: LOCAL_SOURCE,
      workspace: {} as any,
    });

    expect(tools["agentDemo_demoTool"]).toBeDefined();
    expect(tools["agent-Demo-_demoTool"]).toBeUndefined();
  });

  it("preserves explicit plugin tool exposure", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            tools() {
              return {
                directTool: demoPluginTool("Direct tool", "direct"),
                defaultTool: demoPluginTool(),
              };
            },
          },
        }),
      ],
    });
    const tools = getPluginTools({
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: LOCAL_DESTINATION.conversationId,
      destination: LOCAL_DESTINATION,
      egress: TEST_EGRESS,
      source: LOCAL_SOURCE,
      workspace: {} as any,
    });

    expect(tools["agentDemo_directTool"]?.exposure).toBe("direct");
    expect(tools["agentDemo_defaultTool"]?.exposure).toBe("deferred");
  });

  it("registers plugin tools without enforcing the lint naming convention", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            tools() {
              return {
                deployment_create: demoPluginTool(),
              };
            },
          },
        }),
      ],
    });
    const tools = getPluginTools({
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: LOCAL_DESTINATION.conversationId,
      destination: LOCAL_DESTINATION,
      egress: TEST_EGRESS,
      source: LOCAL_SOURCE,
      workspace: {} as any,
    });
    expect(tools["agentDemo_deployment_create"]?.identity).toEqual({
      id: "agent-demo.deployment_create",
      name: "deployment_create",
      plugin: "agent-demo",
    });
  });

  it("prefixes plugin tools so local names cannot conflict with core tools", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            tools() {
              return {
                loadSkill: demoPluginTool(),
              };
            },
          },
        }),
      ],
    });
    const tools = createTools(
      [],
      {},
      {
        app: builtApp,
        turnTools: rootTurnTools,
        conversationId: LOCAL_DESTINATION.conversationId,
        destination: LOCAL_DESTINATION,
        egress: TEST_EGRESS,
        source: LOCAL_SOURCE,
        workspace: {} as any,
      },
      { toolState: createToolState() },
    );
    expect(tools["loadSkill"]).toBeDefined();
    expect(tools["agentDemo_loadSkill"]).toBeDefined();
  });

  it("activates MCP providers for wrapper tool calls", async () => {
    let captured: ToolRegistrationHookContext | undefined;
    const activeProviders = new Set<string>();
    let authorizationPending = false;
    const activateProvider = vi.fn(async (provider: string) => {
      if (!authorizationPending) {
        activeProviders.add(provider);
      }
      return !authorizationPending;
    });
    const callWrappedTool = vi.fn(async () => ({
      status: "success" as const,
      content: [{ type: "text" as const, text: "created" }],
      structuredContent: { identifier: "ENG-123" },
    }));
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "linear",
            displayName: "Linear",
            description: "Linear",
            mcp: {
              transport: "http",
              url: "https://mcp.linear.example.test/mcp",
              wrappedTools: ["create_issue"],
            },
          },
          hooks: {
            tools() {
              return {};
            },
            disabledTools(ctx) {
              captured = ctx;
              return {};
            },
          },
        }),
      ],
    });
    getPluginTools({
      app: builtApp,
      turnTools: rootTurnTools,
      conversationId: LOCAL_DESTINATION.conversationId,
      destination: LOCAL_DESTINATION,
      egress: TEST_EGRESS,
      mcpToolManager: {
        activateProvider,
        callWrappedTool,
        getActiveProviders: () => [...activeProviders],
      } as never,
      source: LOCAL_SOURCE,
      workspace: {} as any,
    });

    await expect(
      captured?.mcp?.callTool({
        name: "create_issue",
        arguments: { title: "Wrapped issue" },
        toolCallId: "call-1",
      }),
    ).resolves.toMatchObject({
      status: "success",
      structuredContent: { identifier: "ENG-123" },
    });
    expect(activateProvider).toHaveBeenCalledWith("linear");
    expect(callWrappedTool).toHaveBeenCalledWith(
      "linear",
      "create_issue",
      { title: "Wrapped issue" },
      { toolCallId: "call-1" },
    );
    authorizationPending = true;
    activeProviders.clear();
    callWrappedTool.mockClear();
    await expect(
      captured?.mcp?.callTool({ name: "create_issue" }),
    ).resolves.toEqual({ status: "authorization_pending" });
    expect(callWrappedTool).not.toHaveBeenCalled();
  });

  it("validates plugin task registration names", () => {
    createTestAppContext();
    expect(() =>
      createTestAppContext({
        plugins: [
          defineJuniorPlugin({
            manifest: {
              name: "agent-demo",
              displayName: "Agent Demo",
              description: "Agent demo",
            },
            tasks: {
              processSession: {
                run() {},
              },
            },
          }),
        ],
      }),
    ).not.toThrow();

    expect(() =>
      createTestAppContext({
        plugins: [
          defineJuniorPlugin({
            manifest: {
              name: "agent-demo",
              displayName: "Agent Demo",
              description: "Agent demo",
            },
            tasks: {
              "bad-task": {
                run() {},
              },
            },
          }),
        ],
      }),
    ).toThrow('Plugin task "bad-task"');

    expect(() =>
      createTestAppContext({
        plugins: [
          defineJuniorPlugin({
            manifest: {
              name: "agent-demo",
              displayName: "Agent Demo",
              description: "Agent demo",
            },
            tasks: {
              processSession: {} as any,
            },
          }),
        ],
      }),
    ).toThrow('Plugin task "processSession"');
  });

  it("collects route handlers from configured plugins", async () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          events: {
            resourceTypes: [
              { type: "demo", supportedEvents: ["demo.created"] },
            ],
            events: { "demo.created": { reach: "resource" } },
            normalizeIdentifier: (identifier) => identifier.toLowerCase(),
          },
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            routes(ctx) {
              return [
                {
                  path: "/demo",
                  async handler() {
                    await ctx.events.publish({
                      eventKey: "demo:event",
                      eventType: "demo.created",
                      occurredAtMs: 1,
                      identifier: "Resource:1",
                      trustedSummary: "s".repeat(EVENT_SUMMARY_MAX_LENGTH + 1),
                      untrustedText: "u".repeat(EVENT_TEXT_MAX_LENGTH + 1),
                    });
                    return new Response("demo");
                  },
                },
              ];
            },
          },
        }),
      ],
    });
    const publish = vi.fn(async (_event: Event) => {});
    const routes = getPluginRoutes({
      app: builtApp,
      sendPluginTask: createVercelPluginTaskSender(builtApp),
      dispatchForIdentity,
      events: { publish },
    });

    expect(routes).toHaveLength(1);
    expect(routes[0]?.pluginName).toBe("agent-demo");
    expect(routes[0]?.path).toBe("/demo");
    const response = await routes[0]!.handler(
      new Request("http://localhost/demo"),
    );
    await expect(response.text()).resolves.toBe("demo");
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "demo:event",
        identifier: "resource:1",
        namespace: "agent-demo",
      }),
    );
    const published = publish.mock.calls[0]?.[0];
    expect(published?.trustedSummary).toHaveLength(EVENT_SUMMARY_MAX_LENGTH);
    expect(published?.untrustedText).toHaveLength(EVENT_TEXT_MAX_LENGTH);
  });

  it("rejects plugin-supplied event namespaces", async () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            routes(ctx) {
              return [
                {
                  path: "/demo",
                  async handler() {
                    await ctx.events.publish({
                      eventKey: "other:event",
                      eventType: "demo.created",
                      occurredAtMs: 1,
                      identifier: "resource:1",
                      namespace: "other",
                      trustedSummary: "Demo created",
                    } as any);
                    return new Response("demo");
                  },
                },
              ];
            },
          },
        }),
      ],
    });
    const publish = vi.fn(async () => {});
    const [route] = getPluginRoutes({
      app: builtApp,
      sendPluginTask: createVercelPluginTaskSender(builtApp),
      dispatchForIdentity,
      events: { publish },
    });

    await expect(
      route!.handler(new Request("http://localhost/demo")),
    ).rejects.toThrow(/Unrecognized key.*namespace/s);
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "without a registration",
      events: undefined,
      error: "without an active registration",
    },
    {
      label: "while its registration is disabled",
      events: {
        resourceTypes: [{ type: "demo", supportedEvents: ["demo.created"] }],
        events: { "demo.created": { reach: "resource" as const } },
        isEnabled: () => false,
      },
      error: "without an active registration",
    },
    {
      label: "when the event type is undeclared",
      events: {
        resourceTypes: [{ type: "demo", supportedEvents: ["demo.created"] }],
        events: { "demo.created": { reach: "resource" as const } },
      },
      error: 'did not register event "demo.deleted"',
    },
  ])("rejects event publication $label", async ({ events, error }) => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          ...(events ? { events } : undefined),
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            routes(ctx) {
              return [
                {
                  path: "/demo",
                  async handler() {
                    await ctx.events.publish({
                      eventKey: "demo:event",
                      eventType: "demo.deleted",
                      occurredAtMs: 1,
                      identifier: "resource:1",
                      trustedSummary: "Demo deleted",
                    });
                    return new Response("demo");
                  },
                },
              ];
            },
          },
        }),
      ],
    });
    const publish = vi.fn(async () => {});
    const [route] = getPluginRoutes({
      app: builtApp,
      sendPluginTask: createVercelPluginTaskSender(builtApp),
      dispatchForIdentity,
      events: { publish },
    });

    await expect(
      route!.handler(new Request("http://localhost/demo")),
    ).rejects.toThrow(error);
    expect(publish).not.toHaveBeenCalled();
  });

  it("rejects invalid route methods from configured plugins", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            routes() {
              return [
                {
                  method: "TRACE" as never,
                  path: "/demo",
                  handler: () => new Response("demo"),
                },
              ];
            },
          },
        }),
      ],
    });
    expect(() =>
      getPluginRoutes({
        app: builtApp,
        sendPluginTask: createVercelPluginTaskSender(builtApp),
        dispatchForIdentity,
        events: { publish: async () => {} },
      }),
    ).toThrow(
      'Plugin route "/demo" from plugin "agent-demo" has invalid method "TRACE"',
    );
  });

  it("rejects routes that combine ALL with explicit methods", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            routes() {
              return [
                {
                  method: ["ALL", "GET"],
                  path: "/demo",
                  handler: () => new Response("demo"),
                },
              ];
            },
          },
        }),
      ],
    });
    expect(() =>
      getPluginRoutes({
        app: builtApp,
        sendPluginTask: createVercelPluginTaskSender(builtApp),
        dispatchForIdentity,
        events: { publish: async () => {} },
      }),
    ).toThrow(
      'Plugin route "/demo" from plugin "agent-demo" must not combine ALL with explicit methods',
    );
  });

  it("rejects route paths that mix ALL and explicit method registrations", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            routes() {
              return [
                {
                  method: "ALL",
                  path: "/demo",
                  handler: () => new Response("demo"),
                },
                {
                  method: "GET",
                  path: "/demo",
                  handler: () => new Response("demo"),
                },
              ];
            },
          },
        }),
      ],
    });
    expect(() =>
      getPluginRoutes({
        app: builtApp,
        sendPluginTask: createVercelPluginTaskSender(builtApp),
        dispatchForIdentity,
        events: { publish: async () => {} },
      }),
    ).toThrow(
      'Plugin route "/demo" conflicts with an ALL route for the same path',
    );
  });

  it("collects API route apps from configured plugins", async () => {
    let resolveUser: ((email: string) => Promise<unknown>) | undefined;
    let receivedContext: unknown;
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            apiRoutes(ctx) {
              resolveUser = ctx.users.resolve;
              return {
                fetch: (_request, context) => {
                  receivedContext = context;
                  return new Response("api demo");
                },
              };
            },
          },
        }),
      ],
    });
    const routes = getPluginApiRoutes(builtApp, unusedQueue).filter(
      (route) => route.pluginName !== "memory",
    );

    expect(routes).toHaveLength(1);
    expect(routes[0]?.pluginName).toBe("agent-demo");
    const viewer = await resolveUser?.("person@example.com");
    expect(viewer).toMatchObject({ email: "person@example.com" });
    // The same email resolves to the user that the first call created.
    await expect(resolveUser?.("Person@Example.com")).resolves.toEqual(viewer);
    const response = await routes[0]!.app.fetch(
      new Request("http://localhost/demo"),
      {
        auth: {
          user: {
            email: "person@example.com",
            emailVerified: true,
            isAdmin: false,
          },
        },
        pluginName: "agent-demo",
      },
    );
    await expect(response.text()).resolves.toBe("api demo");
    expect(receivedContext).not.toHaveProperty("viewer");
  });

  it("rejects invalid API route apps from configured plugins", () => {
    const builtApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            apiRoutes() {
              return {} as never;
            },
          },
        }),
      ],
    });
    expect(() => getPluginApiRoutes(builtApp, unusedQueue)).toThrow(
      'Plugin apiRoutes hook from plugin "agent-demo" must return a fetch-compatible app',
    );
  });

  it("rejects unsafe Slack conversation links from configured plugins", () => {
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            slackConversationLink() {
              return { url: "javascript:alert(1)" };
            },
          },
        }),
      ],
    });
    expect(() => getPluginSlackConversationLink(app, "slack:C1:123")).toThrow(
      'Plugin "agent-demo" slackConversationLink must return an absolute http(s) URL',
    );
  });

  it("collects operational reports from configured plugins", async () => {
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            async operationalReport(ctx) {
              expect(ctx.nowMs).toBe(123);
              expect("set" in ctx.state).toBe(false);
              await expect(ctx.state.get("dashboard-test")).resolves.toBe(
                undefined,
              );
              return {
                title: "Agent Demo",
                metrics: [{ label: "active", value: "1" }],
                widgets: [
                  {
                    categories: [
                      {
                        id: " 30d ",
                        label: " 30 days ",
                        values: { " created ": 4, ignored: 99 },
                      },
                    ],
                    description: " Rolling activity ",
                    id: " activity ",
                    series: [
                      { key: " created ", label: " Created ", tone: "good" },
                    ],
                    title: " Activity ",
                    type: "bar_chart",
                  },
                ],
              };
            },
          },
        }),
      ],
    });
    await expect(testPluginReports(app)).resolves.toEqual([
      {
        pluginName: "agent-demo",
        title: "Agent Demo",
        metrics: [{ label: "active", value: "1" }],
        widgets: [
          {
            categories: [
              {
                id: "30d",
                label: "30 days",
                values: { created: 4 },
              },
            ],
            description: "Rolling activity",
            id: "activity",
            series: [{ key: "created", label: "Created", tone: "good" }],
            title: "Activity",
            type: "bar_chart",
          },
        ],
      },
    ]);
  });

  it("keeps the newest chart categories when sanitizing bounded reports", async () => {
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            operationalReport() {
              return {
                widgets: [
                  {
                    categories: Array.from({ length: 101 }, (_, index) => ({
                      id: `day-${index + 1}`,
                      label: `Day ${index + 1}`,
                      values: { created: index + 1 },
                    })),
                    id: "activity",
                    series: [{ key: "created", label: "Created" }],
                    title: "Activity",
                    type: "bar_chart" as const,
                  },
                ],
              };
            },
          },
        }),
      ],
    });
    const reports = await getPluginOperationalReports(app, 123);
    expect(reports[0]?.widgets?.[0]?.categories).toHaveLength(100);
    expect(reports[0]?.widgets?.[0]?.categories[0]?.id).toBe("day-2");
    expect(reports[0]?.widgets?.[0]?.categories.at(-1)?.id).toBe("day-101");
  });

  it("contains failed operational reports per plugin", async () => {
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            operationalReport() {
              return {
                title: "Agent Demo",
                metrics: [{ label: "active", value: "1" }],
              };
            },
          },
        }),
        defineJuniorPlugin({
          manifest: {
            name: "broken-demo",
            displayName: "Broken Demo",
            description: "Broken demo",
          },
          hooks: {
            operationalReport() {
              throw new Error("database unavailable");
            },
          },
        }),
      ],
    });
    await expect(testPluginReports(app)).resolves.toEqual([
      {
        pluginName: "agent-demo",
        title: "Agent Demo",
        metrics: [{ label: "active", value: "1" }],
      },
      {
        generatedAt: "1970-01-01T00:00:00.123Z",
        pluginName: "broken-demo",
        recordSets: [
          {
            emptyText: "This plugin report failed to load.",
            title: "Error",
          },
        ],
        metrics: [{ label: "report", tone: "danger", value: "failed" }],
        title: "broken-demo",
      },
    ]);
  });

  it("collects profile reports and skips plugin failures", async () => {
    const subject = {
      email: "subject@example.com",
      id: "user-subject",
      identities: [],
    };
    const viewer = {
      email: "viewer@example.com",
      id: "user-viewer",
      identities: [],
    };
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            async profileReport(ctx) {
              expect(ctx.nowMs).toBe(123);
              expect(ctx.subject).toEqual(subject);
              expect(ctx.viewer).toEqual(viewer);
              expect("set" in ctx.state).toBe(false);
              return {
                title: "Agent Demo",
                metrics: [{ label: "prs", value: "2" }],
              };
            },
          },
        }),
        defineJuniorPlugin({
          manifest: {
            name: "broken-demo",
            displayName: "Broken Demo",
            description: "Broken demo",
          },
          hooks: {
            profileReport() {
              throw new Error("database unavailable");
            },
          },
        }),
        defineJuniorPlugin({
          manifest: {
            name: "empty-demo",
            displayName: "Empty Demo",
            description: "Empty demo",
          },
          hooks: {
            profileReport() {
              return undefined;
            },
          },
        }),
      ],
    });
    await expect(
      getPluginProfileReports(app, { nowMs: 123, subject, viewer }),
    ).resolves.toEqual([
      {
        pluginName: "agent-demo",
        title: "Agent Demo",
        metrics: [{ label: "prs", value: "2" }],
      },
    ]);
  });

  it("runs sandbox and tool lifecycle hooks from configured plugins", async () => {
    const writes: Array<{ content: string | Uint8Array; path: string }> = [];
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            async sandboxPrepare(ctx) {
              expect(ctx.actor).toEqual(TEST_ACTOR);
              await ctx.sandbox.writeFile({
                path: `${ctx.sandbox.juniorRoot}/prepared.txt`,
                content: TEST_ACTOR.userId,
              });
            },
            beforeToolExecute(ctx) {
              expect(ctx.actor).toEqual(TEST_ACTOR);
              // No `actors` getter was passed to createPluginHookRunner, so the
              // hook context falls back to the single run actor.
              expect(ctx.actors).toEqual([TEST_ACTOR]);
              ctx.env.set("AGENT_PLUGIN", TEST_ACTOR.userId);
              if (
                typeof ctx.tool.input === "object" &&
                ctx.tool.input &&
                "command" in ctx.tool.input &&
                ctx.tool.input["command"] === "replace me"
              ) {
                ctx.decision.replaceInput({
                  ...ctx.tool.input,
                  command: "replaced",
                });
              }
              if (
                typeof ctx.tool.input === "object" &&
                ctx.tool.input &&
                "command" in ctx.tool.input &&
                ctx.tool.input["command"] === "denied"
              ) {
                ctx.decision.deny("blocked by plugin");
              }
              if (
                typeof ctx.tool.input === "object" &&
                ctx.tool.input &&
                "command" in ctx.tool.input &&
                ctx.tool.input["command"] === "redirected"
              ) {
                ctx.decision.redirect("use otherTool instead");
              }
            },
          },
        }),
      ],
    });
    const runner = createPluginHookRunner(app, {
      actor: TEST_ACTOR,
    });

    await runner.prepareSandbox(fakeSandbox(writes));
    expect(writes).toEqual([
      {
        path: "/vercel/sandbox/.junior/prepared.txt",
        content: "U123",
      },
    ]);

    await expect(
      runner.beforeToolExecute({
        name: "bash",
        input: { command: "denied" },
      }),
    ).rejects.toEqual(new PluginToolDeniedError("blocked by plugin"));
    await expect(
      runner.beforeToolExecute({
        name: "bash",
        input: { command: "redirected" },
      }),
    ).rejects.toEqual(
      new ToolInputError("use otherTool instead", {
        reason: "plugin_redirect",
      }),
    );

    const before = await runner.beforeToolExecute({
      name: "bash",
      input: {
        command: "replace me",
        env: { PUBLIC_MODE: "preview" },
      },
    });
    expect(before.input).toEqual({
      command: "replaced",
      env: { PUBLIC_MODE: "preview" },
    });
    expect(before.env).toEqual({ AGENT_PLUGIN: "U123" });
  });

  it("gives beforeToolExecute the Run's Workspace reads", async () => {
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const db = testApp().sql.db();
    const now = new Date("2026-11-04T00:00:00.000Z");
    await db.insert(juniorWorkspaces).values({
      id: workspaceId,
      name: "junior",
      setupScript: "",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(juniorWorkspaceRepos).values({
      workspaceId,
      provider: "github",
      repo: "getsentry/junior",
    });
    const seen: unknown[] = [];
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            async beforeToolExecute(ctx) {
              seen.push({
                active: await ctx.workspaces.active(),
                matches: await ctx.workspaces.findByRepository({
                  provider: "github",
                  repo: "getsentry/junior",
                }),
              });
            },
          },
        }),
      ],
    });
    let activeWorkspaceId: string | undefined;
    const runner = createPluginHookRunner(app, {
      toolRun: {
        conversationId: "slack:C1:1700000000.000100",
        models: app.config.bot,
        turnId: "turn-1",
        sandbox: () => ({
          workspace: fakeSandbox([]),
          workspaceId: () => activeWorkspaceId,
        }),
      },
    });

    await runner.beforeToolExecute({ name: "bash", input: { command: "ls" } });
    activeWorkspaceId = workspaceId;
    await runner.beforeToolExecute({ name: "bash", input: { command: "ls" } });

    expect(seen).toEqual([
      { active: undefined, matches: ["junior"] },
      { active: { name: "junior" }, matches: ["junior"] },
    ]);
  });

  it("runs Workspace preparation non-interactively with owner cancellation", async () => {
    const runCommand = vi.fn(async (_input: SandboxCommandInput) => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
    }));
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            async workspacePrepare(ctx) {
              await ctx.sandbox.run({
                cmd: "git",
                args: ["clone", "https://example.com/demo.git", "demo"],
                cwd: ctx.sandbox.root,
              });
              return async () => {
                await ctx.sandbox.run({
                  cmd: "git",
                  args: ["-C", "demo", "reset", "--hard"],
                  cwd: ctx.sandbox.root,
                });
              };
            },
          },
        }),
      ],
    });
    const controller = new AbortController();
    const sandbox = {
      ...fakeSandbox([]),
      runCommand,
    };

    const finalize = await createPluginHookRunner(app).prepareWorkspace(
      sandbox,
      [
        {
          provider: "agent-demo",
          repo: "example/demo",
        },
      ],
      controller.signal,
    );

    expect(runCommand).toHaveBeenCalledTimes(1);
    await finalize();
    expect(runCommand).toHaveBeenCalledTimes(2);
    const command = runCommand.mock.calls[0]?.[0];
    expect(command).toMatchObject({
      cmd: "bash",
      cwd: "/vercel/sandbox",
      signal: controller.signal,
    });
    expect(command?.args?.[0]).toBe("-c");
    expect(command?.args?.[1]).toContain("GIT_TERMINAL_PROMPT");
    expect(command?.args?.[1]).toContain(
      "'git' 'clone' 'https://example.com/demo.git' 'demo'",
    );
  });

  it("rejects unhandled Workspace repository providers before preparation", async () => {
    const workspacePrepare = vi.fn(async () => {});
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: { workspacePrepare },
        }),
      ],
    });
    await expect(
      createPluginHookRunner(app).prepareWorkspace(fakeSandbox([]), [
        {
          provider: "agent-demo",
          repo: "example/demo",
        },
        {
          provider: "missing-provider",
          repo: "example/missing",
        },
      ]),
    ).rejects.toThrow(
      "Workspace repository providers have no preparation hook: missing-provider",
    );
    expect(workspacePrepare).not.toHaveBeenCalled();
  });

  it("rejects colliding Workspace checkout paths from short repository names", async () => {
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "github",
            displayName: "GitHub",
            description: "GitHub",
          },
          hooks: {
            async workspacePrepare() {},
          },
        }),
      ],
    });
    await expect(
      createPluginHookRunner(app).prepareWorkspace(fakeSandbox([]), [
        {
          provider: "github",
          repo: "getsentry/sentry",
        },
        {
          provider: "github",
          repo: "acme/sentry",
        },
      ]),
    ).rejects.toThrow("Workspace checkout path collision: repos/sentry");
  });

  it("materializes beforeToolExecute actors from the live actors getter per call", async () => {
    const seenActorSets: unknown[][] = [];
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "agent-demo",
            displayName: "Agent Demo",
            description: "Agent demo",
          },
          hooks: {
            beforeToolExecute(ctx) {
              seenActorSets.push(ctx.actors ?? []);
            },
          },
        }),
      ],
    });
    const SECOND_ACTOR = {
      platform: "slack",
      teamId: "T123",
      userId: "U456",
    } as const;
    // Mirrors how the run threads committed instruction provenance: the
    // getter reads live state, so mid-run growth (steering) is visible to
    // the next tool call without re-creating the hook runner.
    let liveActors: unknown[] = [TEST_ACTOR];
    const runner = createPluginHookRunner(app, {
      actor: TEST_ACTOR,
      actors: () => liveActors as never,
    });

    await runner.beforeToolExecute({ name: "bash", input: {} });
    liveActors = [TEST_ACTOR, SECOND_ACTOR];
    await runner.beforeToolExecute({ name: "bash", input: {} });

    expect(seenActorSets).toEqual([[TEST_ACTOR], [TEST_ACTOR, SECOND_ACTOR]]);
  });
});

// The context of each runtime, without the app that the test adds.
type ContextWithoutApp = ToolRuntimeContext extends infer Context
  ? Context extends unknown
    ? Omit<Context, "app">
    : never
  : never;

describe("getPluginTools channel resolution", () => {
  function capturePluginContext(
    context: ContextWithoutApp = {
      turnTools: rootTurnTools,
      conversationId: LOCAL_DESTINATION.conversationId,
      destination: LOCAL_DESTINATION,
      egress: TEST_EGRESS,
      source: LOCAL_SOURCE,
      workspace: {} as any,
    },
    config?: AppContext["config"],
  ) {
    let captured: ToolRegistrationHookContext | undefined;
    const app = createTestAppContext({
      config,
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "capture",
            displayName: "Capture",
            description: "Capture plugin context",
          },
          hooks: {
            tools() {
              return {};
            },
            disabledTools(ctx) {
              captured = ctx;
              return {};
            },
          },
        }),
      ],
    });
    getPluginTools({ ...context, app });
    if (!captured) {
      throw new Error("capture plugin tools hook was not called");
    }
    return captured;
  }

  it("passes runtime-owned destination directly to plugin hooks", () => {
    const source = slackSource("DDM");
    const ctx = capturePluginContext({
      conversationId: "slack:DDM:1712345.0001",
      turnTools: rootTurnTools,
      source,
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "COUT",
      },
      egress: TEST_EGRESS,
      workspace: {} as any,
    });
    expect(ctx.source).toEqual(source);
    expect(ctx.destination).toEqual({
      platform: "slack",
      teamId: "T123",
      channelId: "COUT",
    });
  });

  it("computes channelCapabilities from the Conversation Location", () => {
    // DM channel: canvas and reactions yes, standalone channel-post no
    const ctx = capturePluginContext({
      conversationId: "slack:DDM:1712345.0001",
      turnTools: rootTurnTools,
      source: slackSource("DDM"),
      location: {
        id: "location:T123:DDM",
        provider: "slack",
        teamId: "T123",
        channelId: "DDM",
        threadTs: "1712345.0001",
      },
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "COUT",
      },
      egress: TEST_EGRESS,
      workspace: {} as any,
    });
    expect(ctx.slack?.channelCapabilities.canCreateCanvas).toBe(true);
    expect(ctx.slack?.channelCapabilities.canAddReactions).toBe(true);
    expect(ctx.slack?.channelCapabilities.canPostToChannel).toBe(false);
  });

  it("exposes Slack context and Actor for a Parent message", () => {
    const ctx = capturePluginContext({
      turnTools: rootTurnTools,
      conversationId: "agent-invocation:invocation-1",
      source: { kind: "parent_message" },
      actor: TEST_ACTOR,
      destination: SLACK_DESTINATION,
      location: {
        id: "location:T123:DDM",
        provider: "slack",
        teamId: "T123",
        channelId: "DDM",
      },
      egress: TEST_EGRESS,
      workspace: {} as any,
    });

    expect(ctx.source).toEqual({ kind: "parent_message" });
    expect(ctx.actor).toEqual(TEST_ACTOR);
    expect(ctx.slack?.channelCapabilities.canCreateCanvas).toBe(true);
  });

  it("creates a direct credential subject when channelId is a DM", () => {
    const ctx = capturePluginContext({
      conversationId: "slack:DDM:1712345.0001",
      turnTools: rootTurnTools,
      source: slackSource("DDM"),
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "COUT",
      },
      egress: TEST_EGRESS,
      actor: TEST_ACTOR,
      workspace: {} as any,
    });

    expect(ctx.slack?.credentialSubject).toMatchObject({
      type: "user",
      userId: "U123",
      allowedWhen: "private-direct-conversation",
    });
  });

  it("does not create a credential subject when channelId is not a DM", () => {
    const ctx = capturePluginContext({
      conversationId: "slack:DDM:1712345.0001",
      turnTools: rootTurnTools,
      source: slackSource("CSOURCE"),
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "COUT",
      },
      egress: TEST_EGRESS,
      actor: TEST_ACTOR,
      workspace: {} as any,
    });

    expect(ctx.slack?.credentialSubject).toBeUndefined();
  });

  it("exposes conversationId to plugins", () => {
    const ctx = capturePluginContext({
      conversationId: "slack:DDM:1780479160.406339",
      destination: SLACK_DESTINATION,
      egress: TEST_EGRESS,
      turnTools: rootTurnTools,
      source: SLACK_SOURCE,
      workspace: {} as any,
    });

    expect(ctx.conversationId).toBe("slack:DDM:1780479160.406339");
  });

  it("exposes db to plugin hooks", () => {
    const ctx = capturePluginContext();

    expect(ctx.db).toEqual(expect.any(Object));
  });

  it("does not synthesize Slack context from local destinations", () => {
    const ctx = capturePluginContext();
    expect(ctx.destination).toEqual(LOCAL_DESTINATION);
    expect(ctx.source).toEqual(LOCAL_SOURCE);
    expect(ctx.slack).toBeUndefined();
  });

  it("exposes the dashboard conversation link outside Slack", () => {
    const configured = patchConfig(testApp(), {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    const ctx = capturePluginContext(undefined, configured.config);
    expect(ctx.slack).toBeUndefined();
    expect(ctx.conversationLink).toEqual({
      url: `https://junior.example.com/conversations/${encodeURIComponent(LOCAL_DESTINATION.conversationId)}`,
    });
  });
});
