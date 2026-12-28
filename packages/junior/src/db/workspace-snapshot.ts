export type WorkspaceSnapshotBuildStatus = "building" | "failed";
export type WorkspaceSnapshotStatus = WorkspaceSnapshotBuildStatus | "ready";
export type WorkspaceSnapshotBuildPhase =
  | "created"
  | "dependencies_installed"
  | "repositories_prepared";
