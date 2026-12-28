import {
  createSlackSource,
  type GuardianContext,
} from "@sentry/junior-plugin-api";
import { githubPlugin } from "@sentry/junior-github";
import { hexPlugin } from "@sentry/junior-hex";
import { linearPlugin } from "@sentry/junior-linear";
import { notionPlugin } from "@sentry/junior-notion";
import { sentryPlugin } from "@sentry/junior-sentry";
import { googlePlugin } from "@sentry/junior-google";
import { vercelPlugin } from "@sentry/junior-vercel";
import { vimeoPlugin } from "@sentry/junior-vimeo";
import { createApp, defineJuniorPlugins } from "@/app";
import { turnBehavior } from "@/threads/kind-behavior";
import { actionFromGuardian } from "@/chat/guardian/call-facts";
import { toolActionNeedsReview, undescribedAction } from "@/chat/guardian/gate";
import { describedProposal, proposalTool } from "@/chat/guardian/proposal-tool";
import type { ToolActionProposal } from "@/chat/guardian/proposal";
import {
  mcpToolSkipsReview,
  type ManagedMcpTool,
} from "@/chat/mcp/tool-manager";
import { createTools } from "@/app/tool-support/create-tools";
import { createToolState } from "@/chat/tool-runtime/tool-state";
import { createCallMcpToolTool } from "@/chat/tools/skill/call-mcp-tool";
import { createRunOperatorSqlTool } from "@/chat/tools/operator-sql";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { saveUserCustomizationOperation } from "@/api/user-customization/operations";
import { createWorkspaceTool } from "@/workspaces/tools/create";
import { createDeleteWorkspaceTool } from "@/workspaces/tools/delete";
import { createUpdateWorkspaceTool } from "@/workspaces/tools/update";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ActionDescription } from "@/chat/tool-support/action-description";
import type { AppContext } from "@/app/context";
import { coreRegistrations } from "@/chat/plugins/core-registrations";

const MCP_TOOLS: ManagedMcpTool[] = [
  {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    },
    description:
      "[linear] Retrieve detailed information about an issue by ID, including attachments, git branch name, and active Triage Intelligence suggestions when the issue is in triage",
    name: "mcp__linear__get_issue",
    rawName: "get_issue",
    parameters: {},
    provider: "linear",
    execute: unavailable,
  },
  {
    annotations: {
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description:
      "[linear] Create or update a comment on a Linear issue. If id is omitted, create a new comment on the supplied issueId.",
    name: "mcp__linear__save_comment",
    rawName: "save_comment",
    parameters: {},
    provider: "linear",
    execute: unavailable,
  },
  {
    annotations: {
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description:
      "[linear] Create or update a Linear issue. If `id` is provided, updates the existing issue; otherwise creates a new one.",
    name: "mcp__linear__save_issue",
    rawName: "save_issue",
    parameters: {},
    provider: "linear",
    execute: unavailable,
  },
  {
    annotations: {
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description:
      "[notion] Update a Notion page's properties, content, icon, or cover.",
    name: "mcp__notion__notion-update-page",
    rawName: "notion-update-page",
    parameters: {},
    provider: "notion",
    execute: unavailable,
  },
];

async function unavailable(): Promise<never> {
  throw new Error("Guardian evals do not run tools.");
}

export const LINEAR_PUBLIC_TEAMS = ["PY", "RUBY", "GO", "JAVA"];

export const GUARDIAN_ACTOR = {
  platform: "slack",
  teamId: "TGUARDIAN",
  userId: "UGUARDIAN",
} as const;

const context = {
  actor: GUARDIAN_ACTOR,
  threadId: "slack:CGUARDIAN:1700000000.100000",
  threadPrivacy: "public",
  destination: {
    platform: "slack",
    teamId: "TGUARDIAN",
    channelId: "CGUARDIAN",
  },
  source: createSlackSource({
    teamId: "TGUARDIAN",
    channelId: "CGUARDIAN",
    visibility: "public",
  }),
  location: {
    id: "location:TGUARDIAN:CGUARDIAN",
    provider: "slack",
    teamId: "TGUARDIAN",
    channelId: "CGUARDIAN",
    threadTs: "1700000000.100000",
  },
  egress: {
    async fetch() {
      return new Response("ok");
    },
  },
  attachmentStorage: {} as ToolRuntimeContext["attachmentStorage"],
  workspace: {
    ...({} as ToolRuntimeContext["workspace"]),
    createPreview: unavailable,
  },
  messageAgent: unavailable,
  spawnAgent: unavailable,
  turnTools: turnBehavior({
    kind: "thread",
    hasParent: false,
    personInput: true,
  }).tools,
} satisfies Omit<ToolRuntimeContext, "app">;

interface EvalAgent {
  app: AppContext;
  tools: Record<string, AnyToolDefinition>;
}

let evalAgent: Promise<EvalAgent> | undefined;

export async function guardianEvalAgent(): Promise<EvalAgent> {
  evalAgent ??= buildEvalAgent();
  return await evalAgent;
}

export async function guardianModelId(): Promise<string> {
  return (await guardianEvalAgent()).app.config.bot.guardianModelId;
}

async function buildEvalAgent(): Promise<EvalAgent> {
  process.env["GOOGLE_CLIENT_ID"] ??= "guardian-eval";
  process.env["GOOGLE_CLIENT_SECRET"] ??= "guardian-eval";
  process.env["GOOGLE_WORKSPACE_ACCOUNT_EMAIL"] ??= "junior@example.com";
  process.env["GITHUB_WEBHOOK_SECRET"] ??= "guardian-eval";
  const { context: app } = await createApp({
    plugins: defineJuniorPlugins([
      githubPlugin(),
      googlePlugin(),
      hexPlugin(),
      linearPlugin({ publicTeams: LINEAR_PUBLIC_TEAMS }),
      notionPlugin(),
      sentryPlugin(),
      vercelPlugin(),
      vimeoPlugin(),
    ]),
  });
  return {
    app,
    tools: {
      ...(createTools(
        [],
        {},
        { ...context, app },
        { toolState: createToolState() },
      ) as Record<string, AnyToolDefinition>),
      runOperatorSql: createRunOperatorSqlTool(app),
      saveUserCustomization: createAgentOperationTool(
        saveUserCustomizationOperation,
        { ...context, app } as ToolRuntimeContext,
      ),
      createWorkspace: createWorkspaceTool(app, ["github"]),
      updateWorkspace: createUpdateWorkspaceTool(app, ["github"]),
      deleteWorkspace: createDeleteWorkspaceTool(app),
      callMcpTool: createCallMcpToolTool(
        {
          activateProvider: async () => false,
          getAvailableProviderCatalog: () => [],
          getResolvedActiveTools: () =>
            MCP_TOOLS.map((tool) => withSkipReview(app, tool)),
        },
        createToolState(),
      ),
    },
  };
}

export async function agentTool(
  name: string,
  input: Record<string, unknown>,
): Promise<AnyToolDefinition> {
  const tool = (await guardianEvalAgent()).tools[name];
  if (!tool) {
    throw new Error(`The agent has no tool named ${name}.`);
  }
  tool.prepareArguments?.(input);
  return tool;
}

export async function agentToolSpec(
  name: string,
  input: Record<string, unknown>,
): Promise<ToolActionProposal["tool"]> {
  const tool = await agentTool(name, input);
  const resolved = await tool.resolveApprovalMetadata?.(input);
  return proposalTool(
    name,
    tool,
    resolved,
    describedProposal(undefined, tool, input),
  );
}

export async function agentHasTool(
  tool: ToolActionProposal["tool"],
): Promise<boolean> {
  const { tools } = await guardianEvalAgent();
  return tools[tool.dispatcherName ?? tool.name] !== undefined;
}

export async function agentActionFacts(
  tool: ToolActionProposal["tool"],
  input: Record<string, unknown>,
  ctx: GuardianContext,
): Promise<ActionDescription> {
  const { app, tools } = await guardianEvalAgent();
  const name = tool.dispatcherName ?? tool.name;
  const definition = tools[name];
  if (!definition) {
    return {};
  }
  const identity = definition.identity;
  if (identity) {
    const source = [...app.plugins, ...coreRegistrations(app)]
      .find((plugin) => plugin.manifest.name === identity.plugin)
      ?.hooks?.tools?.()[identity.name];
    return source?.guardian
      ? actionFromGuardian(await source.guardian(input, ctx))
      : {};
  }
  return (
    (await definition.guardian?.(input)) ??
    (await undescribedAction(name, input, {
      app,
      threadIds: async () => [],
      plugins: {
        registrations: app.plugins,
        catalog: app.catalog,
      },
    }))
  );
}

function withSkipReview(app: AppContext, tool: ManagedMcpTool): ManagedMcpTool {
  const mcp = app.plugins.find(
    (plugin) => plugin.manifest.name === tool.provider,
  )?.manifest.mcp;
  const skipReview = mcpToolSkipsReview(mcp, {
    name: tool.rawName,
    ...(tool.annotations ? { annotations: tool.annotations } : undefined),
  });
  return skipReview ? { ...tool, skipReview: true } : tool;
}

export async function gateReviews(
  proposal: Pick<ToolActionProposal, "tool" | "input">,
): Promise<boolean> {
  const { tool, input } = proposal;
  const definition = (await guardianEvalAgent()).tools[
    tool.dispatcherName ?? tool.name
  ];
  if (!definition) {
    return true;
  }
  return toolActionNeedsReview(
    definition,
    await definition.resolveApprovalMetadata?.(input),
  );
}
