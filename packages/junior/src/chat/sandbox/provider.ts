import type { AppContext } from "@/app/context-types";
import type {
  CreateWorkspaceSnapshotBuilderInput,
  WorkspaceSnapshotBuilder,
} from "@/chat/sandbox/snapshot/workspace";
import type {
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
} from "@/chat/plugins/types";
import { createDockerSandboxProvider } from "@/chat/sandbox/docker/provider";
import {
  SandboxCallTimeoutError,
  findInErrorChain,
} from "@/chat/sandbox/errors";
import {
  createVercelSandboxProvider,
  vercelSandboxSdk,
} from "@/chat/sandbox/vercel/provider";
import type {
  CreateSandboxSessionInput,
  SandboxSession,
  SandboxSessionOptions,
} from "@/chat/sandbox/workspace";

export interface SandboxErrorChecks {
  isUnavailable(error: unknown): boolean;
  isMissing(error: unknown): boolean;
  isSnapshotMissing(error: unknown): boolean;
  isSnapshotting(error: unknown): boolean;
  isTransient(error: unknown): boolean;
  isCommandStreamInterrupted(error: unknown): boolean;
}

export interface SnapshotRuntime {
  dependencies: PluginRuntimeDependency[];
  postinstall: PluginRuntimePostinstallCommand[];
}

export interface SandboxProvider {
  errors: SandboxErrorChecks;
  createSession(input: CreateSandboxSessionInput): Promise<SandboxSession>;
  getSession(
    input: { name: string } & SandboxSessionOptions,
  ): Promise<SandboxSession>;
  keepRunningUntil(input: { name: string; untilMs: number }): Promise<boolean>;
  createWorkspaceSnapshotBuilder(
    input: CreateWorkspaceSnapshotBuilderInput,
  ): Promise<void>;
  getWorkspaceSnapshotBuilder(
    name: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceSnapshotBuilder>;
  deleteWorkspaceSnapshotBuilders(names: Iterable<string>): Promise<void>;
  selectSnapshotRuntime?(runtime: SnapshotRuntime): SnapshotRuntime;
}

export type SandboxProviderServices = Pick<
  AppContext,
  "catalog" | "config" | "plugins" | "sql" | "state"
>;

export function createSandboxProvider(
  app: SandboxProviderServices,
): SandboxProvider {
  return app.config.sandbox.provider === "docker"
    ? createDockerSandboxProvider(app)
    : createVercelSandboxProvider(app, vercelSandboxSdk);
}

export function isRetryableSandboxFailure(
  app: Pick<AppContext, "sandboxProvider">,
  error: unknown,
): boolean {
  const errors = app.sandboxProvider.errors;
  return (
    findInErrorChain(
      error,
      (candidate) => candidate instanceof SandboxCallTimeoutError,
    ) ||
    errors.isTransient(error) ||
    errors.isUnavailable(error) ||
    errors.isCommandStreamInterrupted(error)
  );
}
