/** One built file of an artifact version, stored under its SHA-256. */
export interface ArtifactFile {
  bytes: number;
  contentType: string;
  sha256: string;
}

/** An artifact version's files, by build output path, such as `index.html`. */
export type ArtifactManifest = Record<string, ArtifactFile>;
