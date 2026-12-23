import type {
  PluginSandbox,
  PluginWorkspaceToolContext,
} from "@sentry/junior-plugin-api";
import type { JuniorDatabase } from "@/db/db";
import { runNonInteractiveCommand } from "@/chat/sandbox/noninteractive-command";
import {
  SANDBOX_JUNIOR_ROOT,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import {
  getWorkspace,
  listWorkspaceNamesByRepository,
} from "@/chat/sandbox/workspaces/store";
import type {
  SandboxCommandInput,
  SandboxWorkspace,
} from "@/chat/sandbox/workspace";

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

function preparationSignal(
  inputSignal?: AbortSignal,
  ownerSignal?: AbortSignal,
): AbortSignal | undefined {
  if (!inputSignal) return ownerSignal;
  if (!ownerSignal) return inputSignal;
  return AbortSignal.any([inputSignal, ownerSignal]);
}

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
