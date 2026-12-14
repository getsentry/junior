/** One built file of an artifact version, stored under its SHA-256. */
export interface ArtifactFile {
  bytes: number;
  contentType: string;
  sha256: string;
}

/** An artifact version's files, by build output path, such as `index.html`. */
export type ArtifactManifest = Record<string, ArtifactFile>;

/**
 * Where a viewer's reopen of a dev preview in a new sandbox stands. A reopen
 * that finished clears it.
 */
export const ARTIFACT_PREVIEW_REOPEN_STATUSES = [
  "queued",
  "running",
  "failed",
] as const;

/** Where a publish of an artifact's draft from its dev preview stands. */
export const ARTIFACT_PUBLISH_STATUSES = [
  "queued",
  "running",
  "published",
  "failed",
] as const;
