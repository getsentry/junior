import type {
  WorkspaceSnapshotBuildPhase,
  WorkspaceSnapshotBuildStatus,
} from "@/db/workspace-snapshot";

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
