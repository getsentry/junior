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

// Module overview: the one place that chooses a sandbox provider.
//
// Sandbox code reads `app.sandboxProvider` and uses only this contract.
// Provider modules, such as `vercel/provider.ts` and `docker/provider.ts`,
// implement it. The composition root picks one from `JUNIOR_SANDBOX_PROVIDER`,
// unless `createApp` gets its own. Only this module imports a provider module.

/** Provider checks that sort its errors into the cases shared sandbox code handles. */
export interface SandboxErrorChecks {
  /** The current session is gone. Fail this operation and reacquire later. */
  isUnavailable(error: unknown): boolean;
  /** The named Sandbox no longer exists and cannot be resumed. */
  isMissing(error: unknown): boolean;
  /** Booting failed because the snapshot no longer exists. Rebuild it. */
  isSnapshotMissing(error: unknown): boolean;
  /** Booting failed because the snapshot is still being captured. Retry. */
  isSnapshotting(error: unknown): boolean;
  /** The provider API failed for a short time. Keep the job resumable. */
  isTransient(error: unknown): boolean;
  /** A command stream ended before the command reported an exit status. */
  isCommandStreamInterrupted(error: unknown): boolean;
}

/** Runtime dependencies and postinstall commands that one snapshot installs. */
export interface SnapshotRuntime {
  dependencies: PluginRuntimeDependency[];
  postinstall: PluginRuntimePostinstallCommand[];
}

/** Sandbox lifecycle operations that each sandbox provider implements. */
export interface SandboxProvider {
  /** Error checks for errors thrown by this provider's operations. */
  errors: SandboxErrorChecks;
  /** Create a Sandbox and return a session pinned to its first VM session. */
  createSession(input: CreateSandboxSessionInput): Promise<SandboxSession>;
  /** Resume a named Sandbox and return a session pinned to its VM session. */
  getSession(
    input: { name: string } & SandboxSessionOptions,
  ): Promise<SandboxSession>;
  /**
   * Keep a named Sandbox that runs now running until at least `untilMs`, in
   * epoch ms. It never starts a stopped Sandbox, so a viewer cannot wake one.
   * Returns false when the Sandbox is stopped or missing.
   */
  keepRunningUntil(input: { name: string; untilMs: number }): Promise<boolean>;
  /** Create the named, persistent Sandbox that owns one Workspace build. */
  createWorkspaceSnapshotBuilder(
    input: CreateWorkspaceSnapshotBuilderInput,
  ): Promise<void>;
  /** Resume the named Sandbox that owns one Workspace build. */
  getWorkspaceSnapshotBuilder(
    name: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceSnapshotBuilder>;
  /** Permanently delete named Workspace builders. Missing builders are ignored. */
  deleteWorkspaceSnapshotBuilders(names: Iterable<string>): Promise<void>;
  /**
   * Narrow what a snapshot installs. Without it, a snapshot installs every
   * declared runtime dependency and postinstall command.
   */
  selectSnapshotRuntime?(runtime: SnapshotRuntime): SnapshotRuntime;
}

/** App services that a sandbox provider uses. */
export type SandboxProviderServices = Pick<
  AppContext,
  "catalog" | "config" | "plugins" | "sql" | "state"
>;

/** Build the sandbox provider that `config.sandbox.provider` selects. */
export function createSandboxProvider(
  app: SandboxProviderServices,
): SandboxProvider {
  return app.config.sandbox.provider === "docker"
    ? createDockerSandboxProvider(app)
    : createVercelSandboxProvider(app, vercelSandboxSdk);
}

/**
 * True when a sandbox call failed for a short time or lost its VM session, so
 * the work can retry from a saved point and reacquire the sandbox.
 */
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
