import type { AppContext } from "@/app/context-types";
import type { PluginModelIds } from "@/chat/plugins/model";
import type {
  InboundMessageRoute,
  OwnedObjectAnnotation,
  PluginMcpContent,
  RouteInboundMessageContext,
} from "@sentry/junior-plugin-api";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import {
  assertToolChangesObjects,
  saveObjectAnnotations,
} from "@/threads/annotation-results";
import { logInfo, logWarn } from "@/chat/logging";
import {
  runAfterToolExecuteHooks,
  type AfterToolHookInput,
  type ToolHookSandbox,
  type ToolHookTurn,
  type ToolResultNudge,
} from "@/chat/plugins/after-tool-hooks";
import {
  basePluginContext,
  createPluginWorkspaces,
  createSandboxCapability,
  withPluginHookSpan,
} from "@/chat/plugins/hook-context";
import { SANDBOX_JUNIOR_ROOT } from "@/chat/sandbox/paths";
import { PluginToolDeniedError } from "@/chat/tool-support/plugin-tool-denied-error";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { readActorIdentity } from "@/chat/plugins/viewer";
import { resolveWorkOwner } from "@/threads/work-owner";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { Actor } from "@/chat/actor";
import { workspaceRepoCheckoutPath } from "@/workspaces/checkout-path";
import { getRegistrations } from "./registry";

export interface ToolHookInput {
  input: Record<string, unknown>;
  name: string;
}

export interface ToolHookResult {
  env: Record<string, string>;
  input: Record<string, unknown>;
}

export function toolExecutionInput({
  env,
  input,
}: ToolHookResult): Record<string, unknown> {
  if (Object.keys(env).length === 0) return input;
  const inputEnv = input["env"];
  return {
    ...input,
    env: {
      ...(inputEnv && typeof inputEnv === "object" && !Array.isArray(inputEnv)
        ? inputEnv
        : undefined),
      ...env,
    },
  };
}

export interface AfterMcpToolHookInput {
  arguments: Record<string, unknown>;
  content?: PluginMcpContent[];
  conversationId?: string;
  provider: string;
  readOnly: boolean;
  structuredContent?: unknown;
  toolName: string;
}

export interface BeforeMcpToolHookInput {
  arguments: Record<string, unknown>;
  conversationId: string;
  provider: string;
  toolName: string;
}

export interface PluginHookRunner {
  afterMcpTool(input: AfterMcpToolHookInput): Promise<OwnedObjectAnnotation[]>;
  beforeMcpTool(
    input: BeforeMcpToolHookInput,
  ): Promise<Record<string, unknown>>;
  afterToolExecute(input: AfterToolHookInput): Promise<ToolResultNudge[]>;
  beforeToolExecute(input: ToolHookInput): Promise<ToolHookResult>;
  commandEnv(): Promise<Record<string, string>>;
  prepareSandbox(workspace: SandboxWorkspace): Promise<void>;
  routeInboundMessage(
    ctx: RouteInboundMessageContext,
  ): Promise<InboundMessageRoute>;
  prepareWorkspace(
    workspace: SandboxWorkspace,
    repos: Array<{
      provider: string;
      repo: string;
    }>,
    signal?: AbortSignal,
  ): Promise<() => Promise<void>>;
}

const UNROUTED: InboundMessageRoute = {
  route: "stay_quiet",
  reason: "unrouted",
};

function normalizeEnv(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const env: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(value)) {
    if (typeof rawValue === "string") {
      env[key] = rawValue;
    }
  }
  return env;
}

export function createPluginHookRunner(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "sandboxProvider"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  input: {
    actor?: Actor | undefined;
    actors?: (() => Actor[]) | undefined;
    toolRun?: ToolHookTurn & {
      models: PluginModelIds;
      sandbox: () => ToolHookSandbox;
    };
  } = {},
): PluginHookRunner {
  const loaded = getRegistrations(app);

  return {
    async routeInboundMessage(ctx) {
      for (const plugin of loaded) {
        const hook = plugin.hooks?.routeInboundMessage;
        if (!hook) continue;
        // oxlint-disable-next-line no-await-in-loop -- The first router that decides wins.
        const routed = await withPluginHookSpan(
          plugin.manifest.name,
          "routeInboundMessage",
          async () => await hook(ctx),
        );
        if (routed) return routed;
      }
      return UNROUTED;
    },
    async afterToolExecute(tool) {
      if (!input.toolRun) return [];
      const { models, sandbox, ...turn } = input.toolRun;
      return await runAfterToolExecuteHooks(app, {
        models,
        plugins: loaded,
        sandbox: sandbox(),
        tool,
        turn,
      });
    },
    async beforeMcpTool(tool) {
      const plugin = loaded.find(
        (candidate) => candidate.manifest.name === tool.provider,
      );
      const hook = plugin?.hooks?.beforeMcpTool;
      if (!plugin || !hook) return tool.arguments;
      const threadUrl = getDashboardThreadLink(app, tool.conversationId);
      const replaced = await withPluginHookSpan(
        plugin.manifest.name,
        "beforeMcpTool",
        async () =>
          await hook({
            ...basePluginContext(app, plugin),
            agentName: app.config.bot.name,
            ...(threadUrl ? { threadLink: { url: threadUrl } } : undefined),
            resolveWorkOwner: async () =>
              await resolveWorkOwner(app, {
                actor: input.actor,
                conversationId: tool.conversationId,
                resolveActor: async () =>
                  input.actor
                    ? await readActorIdentity(app, input.actor)
                    : undefined,
              }),
            tool: { arguments: tool.arguments, name: tool.toolName },
          }),
      );
      return replaced ?? tool.arguments;
    },
    async afterMcpTool(tool) {
      const cards: OwnedObjectAnnotation[] = [];
      for (const plugin of loaded) {
        if (plugin.manifest.name !== tool.provider) {
          continue;
        }
        const hook = plugin.hooks?.afterMcpTool;
        if (!hook) {
          continue;
        }

        const annotations =
          tool.conversationId && !tool.readOnly
            ? createPluginAnnotations({
                conversationId: tool.conversationId,
                db: app.sql.db(),
                plugin: plugin.manifest.name,
              })
            : undefined;
        try {
          // oxlint-disable-next-line no-await-in-loop -- Plugin names are unique, so at most one plugin owns the MCP provider.
          const result = await hook({
            ...basePluginContext(app, plugin),
            ...(tool.conversationId
              ? { threadId: tool.conversationId }
              : undefined),
            ...(annotations ? { annotations } : undefined),
            result: {
              content: tool.content,
              structuredContent: tool.structuredContent,
            },
            tool: {
              arguments: tool.arguments,
              name: tool.toolName,
            },
          });
          if (result && tool.conversationId) {
            assertToolChangesObjects(plugin.manifest.name, tool.readOnly);
            cards.push(
              // oxlint-disable-next-line no-await-in-loop -- Plugin names are unique, so at most one plugin owns the MCP provider.
              ...(await saveObjectAnnotations(
                app,
                tool.conversationId,
                plugin.manifest.name,
                result.objectAnnotations,
              )),
            );
          }
        } catch (error) {
          logWarn("agent.plugin.after_mcp_tool.failed", {
            "app.plugin.name": plugin.manifest.name,
            "gen_ai.tool.name": tool.toolName,
            "exception.message":
              error instanceof Error ? error.message : String(error),
          });
        }
      }
      return cards;
    },
    async prepareWorkspace(sandbox, repos, signal) {
      const preparers = new Set(
        loaded
          .filter((plugin) => plugin.hooks?.workspacePrepare)
          .map((plugin) => plugin.manifest.name),
      );
      const unhandledProviders = [
        ...new Set(
          repos
            .map((repo) => repo.provider)
            .filter((provider) => !preparers.has(provider)),
        ),
      ].sort();
      if (unhandledProviders.length > 0) {
        throw new Error(
          `Workspace repository providers have no preparation hook: ${unhandledProviders.join(", ")}`,
        );
      }

      const selectedRepos = repos.map((repo) => ({
        provider: repo.provider,
        repo: repo.repo,
        path: workspaceRepoCheckoutPath(repo.repo),
      }));
      const paths = new Set<string>();
      for (const entry of selectedRepos) {
        const key = entry.path.toLowerCase();
        if (paths.has(key)) {
          throw new Error(`Workspace checkout path collision: ${entry.path}`);
        }
        paths.add(key);
      }

      const sandboxCapability = createSandboxCapability(sandbox, signal);
      const finalizers: Array<() => Promise<void> | void> = [];
      for (const plugin of loaded) {
        const hook = plugin.hooks?.workspacePrepare;
        if (!hook) continue;
        const selected = selectedRepos
          .filter((repo) => repo.provider === plugin.manifest.name)
          .map((repo) => ({
            path: repo.path,
            repo: repo.repo,
          }));
        if (selected.length === 0) continue;
        // oxlint-disable-next-line no-await-in-loop -- Plugins prepare the same sandbox, so one runs at a time.
        const finalize = await hook({
          ...basePluginContext(app, plugin),
          repos: selected,
          sandbox: sandboxCapability,
        });
        if (finalize) finalizers.push(finalize);
      }
      return async () => {
        // oxlint-disable-next-line no-await-in-loop -- Finish workspaces in the order that plugins prepared them.
        for (const finalize of finalizers) await finalize();
      };
    },
    async prepareSandbox(sandbox) {
      const sandboxCapability = createSandboxCapability(sandbox);
      for (const plugin of loaded) {
        const pluginName = plugin.manifest.name;
        const hook = plugin.hooks?.sandboxPrepare;
        if (!hook) {
          continue;
        }
        logInfo("agent.plugin.sandbox_preparation.started", {
          "app.plugin.name": pluginName,
        });
        // oxlint-disable-next-line no-await-in-loop -- Plugins prepare the same sandbox, so one runs at a time.
        await withPluginHookSpan(
          pluginName,
          "sandboxPrepare",
          async () =>
            await hook({
              ...basePluginContext(app, plugin),
              actor: input.actor,
              sandbox: sandboxCapability,
            }),
        );
      }
    },
    async commandEnv() {
      const env: Record<string, string> = {};
      const actors = input.actors?.() ?? (input.actor ? [input.actor] : []);
      for (const plugin of loaded) {
        const hook = plugin.hooks?.commandEnv;
        if (!hook) continue;
        // oxlint-disable-next-line no-await-in-loop -- A later plugin can read what an earlier one set.
        await withPluginHookSpan(
          plugin.manifest.name,
          "commandEnv",
          async () =>
            await hook({
              ...basePluginContext(app, plugin),
              actor: input.actor,
              actors,
              juniorRoot: SANDBOX_JUNIOR_ROOT,
              users: {
                resolveActor: async () =>
                  input.actor
                    ? await readActorIdentity(app, input.actor)
                    : undefined,
              },
              env: {
                get: (key) => env[key],
                set(key, value) {
                  env[key] = value;
                },
              },
            }),
        );
      }
      return env;
    },
    async beforeToolExecute(tool) {
      const env: Record<string, string> = {};
      let nextInput = { ...tool.input };
      const actors = input.actors?.() ?? (input.actor ? [input.actor] : []);

      for (const plugin of loaded) {
        const pluginName = plugin.manifest.name;
        const hook = plugin.hooks?.beforeToolExecute;
        if (!hook) {
          continue;
        }
        let replacement: Record<string, unknown> | undefined;
        let blocked: PluginToolDeniedError | ToolInputError | undefined;
        // oxlint-disable-next-line no-await-in-loop -- Each hook gets the arguments that the hook before it replaced.
        await withPluginHookSpan(
          pluginName,
          "beforeToolExecute",
          async () =>
            await hook({
              ...basePluginContext(app, plugin),
              actor: input.actor,
              actors,
              tool: {
                name: tool.name,
                input: nextInput,
              },
              users: {
                resolveActor: async () =>
                  input.actor
                    ? await readActorIdentity(app, input.actor)
                    : undefined,
              },
              juniorRoot: SANDBOX_JUNIOR_ROOT,
              workspaces: createPluginWorkspaces(app, app.sql.db(), () =>
                input.toolRun?.sandbox().workspaceId(),
              ),
              env: {
                get(key) {
                  return env[key] ?? normalizeEnv(nextInput["env"])[key];
                },
                set(key, value) {
                  env[key] = value;
                },
              },
              decision: {
                deny(reason) {
                  blocked = new PluginToolDeniedError(reason);
                },
                redirect(message, options) {
                  blocked = new ToolInputError(message, {
                    reason: options?.reason ?? "plugin_redirect",
                  });
                },
                replaceInput(input) {
                  replacement = input;
                },
              },
            }),
        );

        if (blocked) {
          throw blocked;
        }
        if (replacement !== undefined) {
          if (
            typeof replacement !== "object" ||
            replacement === null ||
            Array.isArray(replacement)
          ) {
            throw new Error(
              `Plugin "${pluginName}" replaced tool input with a non-object value`,
            );
          }
          nextInput = { ...replacement };
        }
      }

      return {
        input: nextInput,
        env,
      };
    },
  };
}
