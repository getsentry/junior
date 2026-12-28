export interface ArtifactFile {
  bytes: number;
  contentType: string;
  sha256: string;
}

export type ArtifactManifest = Record<string, ArtifactFile>;

export const ARTIFACT_PUBLISH_STATUSES = [
  "queued",
  "running",
  "published",
  "failed",
] as const;
