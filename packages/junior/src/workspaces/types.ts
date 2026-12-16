export interface WorkspaceRepo {
  provider: string;
  repo: string;
}

export interface WorkspaceSnapshot {
  id: string;
  generatedAt: Date;
  buildDurationMs: number;
  sizeBytes: number | null;
  profileHash: string;
}

export type WorkspaceSnapshotBuildStatus = "building" | "failed";
export type WorkspaceSnapshotStatus = WorkspaceSnapshotBuildStatus | "ready";
export type WorkspaceSnapshotBuildPhase =
  | "created"
  | "dependencies_installed"
  | "repositories_prepared";

export interface WorkspaceSnapshotBuild {
  id: string;
  status: WorkspaceSnapshotBuildStatus;
  phase: WorkspaceSnapshotBuildPhase;
  profileHash: string;
  startedAt: Date;
  sandboxName: string | null;
  commandId: string | null;
  error: string | null;
}

export interface Workspace {
  id: string;
  name: string;
  setupScript: string;
  vcpus: number | null;
  repos: WorkspaceRepo[];
  snapshot: WorkspaceSnapshot | null;
}
