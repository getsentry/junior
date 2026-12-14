import type { AppContext } from "@/app/context-types";
import type {
  PluginRegistration,
  PluginSandbox,
  PluginWorkspaceToolContext,
} from "@sentry/junior-plugin-api";
import type { JuniorDatabase } from "@/db/db";
import { withSpan, type SetSpanAttributes } from "@/chat/logging";
import { createPluginCache } from "@/chat/plugins/cache";
import { createPluginLogger } from "@/chat/plugins/logging";
import { runNonInteractiveCommand } from "@/chat/sandbox/noninteractive-command";
import {
  SANDBOX_JUNIOR_ROOT,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import {
  getWorkspace,
  listWorkspaceNamesByRepository,
} from "@/workspaces/store";
import type {
  SandboxCommandInput,
  SandboxWorkspace,
} from "@/chat/sandbox/workspace";

/** Build the context fields that every plugin hook receives. */
export function basePluginContext(
  app: Pick<AppContext, "config" | "sql" | "state">,
  plugin: PluginRegistration,
) {
  const name = plugin.manifest.name;
  return {
    plugin: { name },
    cache: createPluginCache(app, name),
    log: createPluginLogger(name),
    db: app.sql.db(),
  };
}

/** Read the active Workspace and the Workspaces that include a repository. */
export function createPluginWorkspaces(
  app: Parameters<typeof getWorkspace>[0],
  db: JuniorDatabase,
  activeWorkspaceId: () => string | undefined,
): PluginWorkspaceToolContext {
  return {
    async active() {
      const id = activeWorkspaceId();
      if (!id) return undefined;
      const workspace = await getWorkspace(app, db, id);
      return workspace ? { name: workspace.name } : {};
    },
    async findByRepository(input) {
      return await listWorkspaceNamesByRepository(db, input);
    },
  };
}

/** Pick one plugin's string config values and drop the plugin name prefix. */
export function pluginConfigValues(
  pluginName: string,
  configuration: Record<string, unknown>,
): Record<string, string> {
  const prefix = `${pluginName}.`;
  return Object.fromEntries(
    Object.entries(configuration).flatMap(([key, value]) =>
      key.startsWith(prefix) && typeof value === "string"
        ? [[key.slice(prefix.length), value]]
        : [],
    ),
  );
}

/** Time one plugin hook call so slow plugins show up in turn traces. */
export async function withPluginHookSpan<T>(
  pluginName: string,
  hookName:
    | "afterToolExecute"
    | "beforeMcpTool"
    | "beforeToolExecute"
    | "commandEnv"
    | "sandboxPrepare"
    | "userPrompt",
  callback: (setSpanAttributes: SetSpanAttributes) => Promise<T>,
): Promise<T> {
  return await withSpan(
    `plugin.hook ${hookName}`,
    "plugin.hook",
    {},
    callback,
    {
      "app.plugin.name": pluginName,
      "app.plugin.hook": hookName,
    },
  );
}

function preparationSignal(
  inputSignal?: AbortSignal,
  ownerSignal?: AbortSignal,
): AbortSignal | undefined {
  if (!inputSignal) return ownerSignal;
  if (!ownerSignal) return inputSignal;
  return AbortSignal.any([inputSignal, ownerSignal]);
}

/** Expose a sandbox to plugin hooks; `ownerSignal` cancels its commands. */
export function createSandboxCapability(
  workspace: SandboxWorkspace,
  ownerSignal?: AbortSignal,
): PluginSandbox {
  return {
    root: SANDBOX_WORKSPACE_ROOT,
    juniorRoot: SANDBOX_JUNIOR_ROOT,
    async readFile(filePath) {
      return (await workspace.readFileToBuffer({ path: filePath })) ?? null;
    },
    async run(input: SandboxCommandInput) {
      const signal = preparationSignal(input.signal, ownerSignal);
      const result = await runNonInteractiveCommand(workspace, {
        ...input,
        ...(signal ? { signal } : undefined),
      });
      return {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
    async writeFile(input) {
      await workspace.writeFiles([
        {
          path: input.path,
          content: input.content,
          ...(input.mode !== undefined ? { mode: input.mode } : undefined),
        },
      ]);
    },
    async writeFileStream(input) {
      await workspace.writeFileStream(input);
    },
  };
}
