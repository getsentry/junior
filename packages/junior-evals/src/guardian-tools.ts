/**
 * The agent's tools for the Guardian evals.
 *
 * A case names a tool and gives its input. This module builds the `tool`
 * field from the same tool definitions that the agent gets, with the
 * production builder. So a case sends Guardian what production sends, and a
 * change to a tool changes the eval prompt too.
 */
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
import type { ManagedMcpTool } from "@/chat/mcp/tool-manager";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import { createCallMcpToolTool } from "@/chat/tools/skill/call-mcp-tool";
import { createRunOperatorSqlTool } from "@/chat/tools/operator-sql";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { saveUserCustomizationOperation } from "@/api/user-customization/operations";
import { createWorkspaceTool } from "@/workspaces/tools/create";
import { createDeleteWorkspaceTool } from "@/workspaces/tools/delete";
import { createUpdateWorkspaceTool } from "@/workspaces/tools/update";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type {
  ActionDescription,
  AnyToolDefinition,
} from "@/chat/tool-support/definition";
import type { AppContext } from "@/app/context";
import { coreRegistrations } from "@/chat/plugins/core-registrations";

/**
 * MCP tools come from the provider's server at run time. These are copies of
 * what the Linear and Notion servers return, as the MCP tool manager resolves
 * them. Their plugins are installed, so their calls get production targets.
 */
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

/** Linear teams whose issues sync to public GitHub repositories. */
export const LINEAR_PUBLIC_TEAMS = ["PY", "RUBY", "GO", "JAVA"];

/** The person who asks in the Guardian evals' Slack thread. */
export const GUARDIAN_ACTOR = {
  platform: "slack",
  teamId: "TGUARDIAN",
  userId: "UGUARDIAN",
} as const;

/** A public Slack thread, like the one of the evals' `slackContext()`. */
const context = {
  actor: GUARDIAN_ACTOR,
  conversationId: "slack:CGUARDIAN:1700000000.100000",
  conversationPrivacy: "public",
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
  // Guardian evals never run a tool, so no tool touches the sandbox or
  // storage. Storage and `createPreview` are set so the agent's attachment
  // and preview tools exist.
  attachmentStorage: {} as ToolRuntimeContext["attachmentStorage"],
  workspace: {
    ...({} as ToolRuntimeContext["workspace"]),
    createPreview: unavailable,
  },
  // A root Run can start and message child agents.
  messageAgent: unavailable,
  spawnAgent: unavailable,
  turnTools: turnBehavior({
    kind: "thread",
    hasParent: false,
    personInput: true,
  }).tools,
} satisfies Omit<ToolRuntimeContext, "app">;

/** The app that the Guardian evals install, and the agent's tools in it. */
interface EvalAgent {
  app: AppContext;
  tools: Record<string, AnyToolDefinition>;
}

let evalAgent: Promise<EvalAgent> | undefined;

/**
 * The evals' app and agent tools, built once. Each test installs its own
 * app context, so the plugins are read from this app, not the installed one.
 */
export async function guardianEvalAgent(): Promise<EvalAgent> {
  evalAgent ??= buildEvalAgent();
  return await evalAgent;
}

async function buildEvalAgent(): Promise<EvalAgent> {
  // The Google plugin registers its tools only when it is configured.
  process.env["GOOGLE_CLIENT_ID"] ??= "guardian-eval";
  process.env["GOOGLE_CLIENT_SECRET"] ??= "guardian-eval";
  process.env["GOOGLE_WORKSPACE_ACCOUNT_EMAIL"] ??= "junior@example.com";
  // createApp registers the plugins as a host does. It only reads the env
  // that the Guardian eval config already set, so the reviewer model stays
  // the same.
  const { context: app } = await createApp({
    plugins: defineJuniorPlugins([
      githubPlugin(),
      googlePlugin(),
      hexPlugin(),
      // An install whose SDK teams sync issues to public repositories.
      linearPlugin({ publicTeams: LINEAR_PUBLIC_TEAMS }),
      notionPlugin(),
      // Its API domains are `internal` for shell commands (`command-hosts`).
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
      // Tools that production offers only on some installs or Runs.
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

/**
 * The `tool` field that production sends when the agent calls `name` with
 * `input`. MCP tools go through `callMcpTool`, as they do for the agent.
 */
export async function agentToolSpec(
  name: string,
  input: Record<string, unknown>,
): Promise<ToolActionProposal["tool"]> {
  const tool = (await guardianEvalAgent()).tools[name];
  if (!tool) {
    throw new Error(`The agent has no tool named ${name}.`);
  }
  const resolved = await tool.resolveApprovalMetadata?.(input);
  // The hook's facts come later, from `designGuardianRequest`, so the line
  // here is the tool's own `describeProposal`.
  return proposalTool(
    name,
    tool,
    resolved,
    describedProposal(undefined, tool, input),
  );
}

/** Whether the agent has the tool, so its description comes from core. */
export async function agentHasTool(
  tool: ToolActionProposal["tool"],
): Promise<boolean> {
  const { tools } = await guardianEvalAgent();
  return tools[tool.dispatcherName ?? tool.name] !== undefined;
}

/**
 * The target and decision that production gives one call: the tool's own
 * `guardian`, or what core gives a tool without one. The evals have no
 * database or provider, so `ctx` stands in for the plugin's cache, provider
 * reads, and code-change records.
 */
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
    (await undescribedAction(
      name,
      await definition.resolveApprovalMetadata?.(input),
      input,
      {
        app,
        // The evals have no database, so no Thread tree.
        conversationIds: async () => [],
        plugins: {
          registrations: app.plugins,
          catalog: app.catalog,
        },
      },
    ))
  );
}

/**
 * Mark a remote tool that its plugin lists in `mcp.guardian.skipReview`, as
 * the MCP tool manager does.
 */
function withSkipReview(app: AppContext, tool: ManagedMcpTool): ManagedMcpTool {
  const skipReview = app.plugins
    .find((plugin) => plugin.manifest.name === tool.provider)
    ?.manifest.mcp?.guardian?.skipReview?.includes(tool.rawName);
  return skipReview ? { ...tool, skipReview: true } : tool;
}

/**
 * Whether the gate sends this call to Guardian, given the metadata that the
 * tool resolves for its input. A call that it does not review runs. A tool
 * that the agent does not have is reviewed.
 */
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
