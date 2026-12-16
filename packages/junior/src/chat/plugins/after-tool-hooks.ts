import type { AppContext } from "@/app/context-types";
import type {
  AfterToolExecuteHookContext,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import { logException, logWarn } from "@/chat/logging";
import {
  basePluginContext,
  createSandboxCapability,
  withPluginHookSpan,
} from "@/chat/plugins/hook-context";
import {
  createPluginDecider,
  createPluginModel,
  type PluginModelIds,
} from "@/chat/plugins/model";
import { createPluginModelCostRecorder } from "@/chat/plugins/model-cost";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { PluginToolDeniedError } from "@/chat/tool-support/plugin-tool-denied-error";
import { isToolInputError } from "@/chat/tool-support/tool-input-error";
import { workspaceRepoCheckoutPath } from "@/workspaces/checkout-path";
import { getWorkspace } from "@/workspaces/store";
import {
  escapeTagTextAndQuotes,
  renderInlineTag,
} from "@sentry/junior-plugin-api";

export interface ToolHookSandbox {
  workspace: SandboxWorkspace;
  workspaceId(): string | undefined;
}

export interface ToolHookTurn {
  conversationId: string;
  turnId: string;
}

export interface AfterToolHookInput {
  input: Record<string, unknown>;
  name: string;
  signal?: AbortSignal;
}

export interface ToolResultNudge {
  message: string;
  pluginName: string;
}

export function renderToolResultNudge(nudge: ToolResultNudge): string {
  return renderInlineTag("plugin-note", escapeTagTextAndQuotes(nudge.message), {
    plugin: nudge.pluginName,
  });
}

export function withToolResultNudges<
  T extends { content: Array<{ type: string }> },
>(result: T, nudges: ToolResultNudge[]): T {
  if (nudges.length === 0) return result;
  return {
    ...result,
    content: [
      ...result.content,
      ...nudges.map((nudge) => ({
        type: "text" as const,
        text: renderToolResultNudge(nudge),
      })),
    ],
  };
}

async function activeWorkspace(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  sandbox: ToolHookSandbox,
): Promise<AfterToolExecuteHookContext["workspace"]> {
  const id = sandbox.workspaceId();
  const workspace = id ? await getWorkspace(app, app.sql.db(), id) : undefined;
  if (!workspace) return undefined;
  return {
    name: workspace.name,
    repos: workspace.repos.map((repo) => ({
      path: workspaceRepoCheckoutPath(repo.repo),
      provider: repo.provider,
      repo: repo.repo,
    })),
  };
}

export async function runAfterToolExecuteHooks(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "sandboxProvider"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    models: PluginModelIds;
    plugins: PluginRegistration[];
    sandbox: ToolHookSandbox;
    tool: AfterToolHookInput;
    turn: ToolHookTurn;
  },
): Promise<ToolResultNudge[]> {
  const modelConfig = { aiGateway: app.config.aiGateway, bot: args.models };
  const hooked = args.plugins.filter(
    (plugin) => plugin.hooks?.afterToolExecute,
  );
  if (hooked.length === 0) return [];

  const { signal } = args.tool;
  const sandbox = createSandboxCapability(args.sandbox.workspace, signal);
  let workspace: AfterToolExecuteHookContext["workspace"];
  try {
    workspace = await activeWorkspace(app, args.sandbox);
  } catch (error) {
    logException(error, "agent.plugin.after_tool_execute.failed", {
      "gen_ai.tool.name": args.tool.name,
    });
    return [];
  }
  const nudges: ToolResultNudge[] = [];
  for (const plugin of hooked) {
    if (signal?.aborted) break;
    const pluginName = plugin.manifest.name;
    const onCost = createPluginModelCostRecorder(app, {
      ...args.turn,
      pluginName,
      source: "afterToolExecute",
      toolName: args.tool.name,
    });
    let denial: string | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop -- A denial stops the hooks after it, and an abort skips them.
      await withPluginHookSpan(
        pluginName,
        "afterToolExecute",
        async (setSpanAttributes) => {
          const reasons = new Set<string>();
          await plugin.hooks!.afterToolExecute!({
            ...basePluginContext(app, plugin),
            decider: createPluginDecider(modelConfig, pluginName, {
              onCost,
              signal,
            }),
            decision: {
              deny(reason) {
                denial = reason;
              },
              nudge(message, options) {
                nudges.push({ message, pluginName });
                if (options?.reason) reasons.add(options.reason);
              },
            },
            model: createPluginModel(modelConfig, pluginName, plugin.model, {
              onCost,
              signal,
            }),
            sandbox,
            ...(signal ? { signal } : undefined),
            tool: { input: args.tool.input, name: args.tool.name },
            ...(workspace ? { workspace } : undefined),
          });
          if (reasons.size > 0) {
            setSpanAttributes({
              "app.plugin.nudge.reason": [...reasons].sort().join(","),
            });
          }
        },
      );
    } catch (error) {
      if (signal?.aborted) break;
      const attributes = {
        "app.plugin.name": pluginName,
        "gen_ai.tool.name": args.tool.name,
      };
      if (isToolInputError(error)) {
        logWarn("agent.plugin.after_tool_execute.failed", {
          ...attributes,
          "error.type": "tool_input_error",
        });
      } else {
        logException(
          error,
          "agent.plugin.after_tool_execute.failed",
          attributes,
        );
      }
      continue;
    }
    if (denial !== undefined) {
      throw new PluginToolDeniedError(denial, { ran: true });
    }
  }
  return nudges;
}
