import { createHash } from "node:crypto";
import path from "node:path";
import { bufferBody, type AttachmentStorage } from "@/chat/attachments/storage";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { mapBounded } from "@/fan-out";
import type { ArtifactManifest } from "./types";

/** One file of a build output, by its path relative to the output root. */
export interface BuiltFile {
  body: Uint8Array;
  path: string;
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 1000;
const MAX_PATH_LENGTH = 512;
// The same rule as the `junior_artifacts` slug check.
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SLUG_LENGTH = 58;
// Each segment is a plain name: no `.` or `..`, no hidden files, and none
// of the characters that a URL path or Blob key treats specially.
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._@-]*$/;

// Browsers get these with `nosniff`, so each type must be exact. Anything
// else downloads instead of rendering.
const CONTENT_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".mjs": "text/javascript; charset=utf-8",
  ".otf": "font/otf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * Storage key of one artifact file. Public images already use the
 * `artifacts/` prefix, so artifact files use their own.
 */
export function artifactFileKey(slug: string, sha256: string): string {
  return `artifact-files/${slug}/${sha256}`;
}

function invalid(message: string, reason: string): ToolInputError {
  return new ToolInputError(message, { reason });
}

function checkPath(filePath: string): void {
  const segments = filePath.split("/");
  if (
    filePath.length > MAX_PATH_LENGTH ||
    !segments.every((segment) => SEGMENT_RE.test(segment))
  ) {
    throw invalid(
      `Build output path ${JSON.stringify(filePath)} is not a plain relative path.`,
      "artifact_path_invalid",
    );
  }
}

/**
 * Check a build output, store each distinct file under its SHA-256, and
 * return the manifest of the version. Keys depend only on the bytes, so a
 * later version of the same artifact overwrites unchanged files with the
 * same bytes, and a failed upload can run again. Files whose SHA-256 is in
 * `stored`, which the artifact's storage already has, are not stored again.
 */
export async function uploadArtifactFiles(args: {
  files: readonly BuiltFile[];
  slug: string;
  storage: Pick<AttachmentStorage, "put">;
  stored?: ReadonlySet<string>;
}): Promise<ArtifactManifest> {
  const { files, slug, storage, stored } = args;
  if (!SLUG_RE.test(slug) || slug.length > MAX_SLUG_LENGTH) {
    throw invalid(
      `Artifact slug ${JSON.stringify(slug)} is not valid.`,
      "artifact_slug_invalid",
    );
  }
  if (files.length > MAX_FILES) {
    throw invalid(
      `The build output has ${files.length} files; the limit is ${MAX_FILES}.`,
      "artifact_too_many_files",
    );
  }
  const manifest: ArtifactManifest = {};
  const bodies = new Map<string, Uint8Array>();
  let totalBytes = 0;
  for (const file of files) {
    checkPath(file.path);
    if (Object.hasOwn(manifest, file.path)) {
      throw invalid(
        `The build output lists ${file.path} twice.`,
        "artifact_path_duplicate",
      );
    }
    const bytes = file.body.byteLength;
    if (bytes > MAX_FILE_BYTES) {
      throw invalid(
        `${file.path} is larger than 5 MB.`,
        "artifact_file_too_large",
      );
    }
    totalBytes += bytes;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw invalid(
        "The build output is larger than 20 MB in total.",
        "artifact_too_large",
      );
    }
    const sha256 = createHash("sha256").update(file.body).digest("hex");
    const contentType =
      CONTENT_TYPES[path.posix.extname(file.path).toLowerCase()] ??
      "application/octet-stream";
    manifest[file.path] = { bytes, contentType, sha256 };
    if (!stored?.has(sha256)) bodies.set(sha256, file.body);
  }
  if (!Object.hasOwn(manifest, "index.html")) {
    throw invalid(
      "The build output has no index.html at its root.",
      "artifact_index_missing",
    );
  }
  // Two paths with the same bytes share one object. Its content type does
  // not matter: each path serves with the type from the manifest.
  await mapBounded(bodies, async ([sha256, body]) => {
    await storage.put({
      body: bufferBody(body),
      bytes: body.byteLength,
      contentType: "application/octet-stream",
      key: artifactFileKey(slug, sha256),
    });
  });
  return manifest;
}
