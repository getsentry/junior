import type {
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
} from "@/chat/plugins/types";
import type {
  CreateSandboxSessionInput,
  SandboxCommandInput,
  SandboxSession,
  SandboxSessionOptions,
} from "@/chat/sandbox/workspace";

export interface CreateWorkspaceSnapshotBuilderInput {
  name: string;
  runtime: string;
  timeoutMs: number;
  resources?: { vcpus: number };
  signal?: AbortSignal | undefined;
}

export interface WorkspaceSnapshotCommand {
  wait(options: { signal: AbortSignal }): Promise<{
    exitCode: number;
    stdout(options?: { signal?: AbortSignal | undefined }): Promise<string>;
    stderr(options?: { signal?: AbortSignal | undefined }): Promise<string>;
  }>;
}

export interface WorkspaceSnapshotBuilder {
  session(): SandboxSession;
  startDetachedCommand(input: SandboxCommandInput): Promise<string>;
  getCommand(
    commandId: string,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<WorkspaceSnapshotCommand>;
  snapshot(options?: {
    signal?: AbortSignal | undefined;
  }): Promise<{ snapshotId: string; sizeBytes?: number }>;
}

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
