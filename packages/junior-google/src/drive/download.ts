/**
 * Save Drive files that are not Docs, Sheets, or Slides in the sandbox. The
 * download streams straight into the sandbox, so the host holds no whole
 * file.
 */
import { posix } from "node:path";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import type { GoogleToolContext } from "../google-api";
import { googleFileRequest, type FileReference } from "./files";

const GOOGLE_APPS_MIME_PREFIX = "application/vnd.google-apps.";
const GiB = 1024 * 1024 * 1024;
/**
 * Largest file that the tool saves in the sandbox, in GiB. The download must
 * finish inside one Turn's 300 s function run, because a Turn cannot resume a
 * partial download. Vercel writes measured 1 GiB in 32 s, so 2 GiB takes about
 * a minute and leaves the rest of the run for the Turn. The 64 GB sandbox
 * disk is not the limit.
 */
const MAX_FILE_GIB = 2;

/**
 * Return whether Drive serves the file's bytes. Google's own types, such as
 * Docs, Drawings, Forms, and folders, have none.
 */
export function isDriveBinaryFile(mimeType: string): boolean {
  return !mimeType.startsWith(GOOGLE_APPS_MIME_PREFIX);
}

/** Narrow a streamed body, which `googleApiRequest` types as unknown. */
function isByteStream(body: unknown): body is ReadableStream<Uint8Array> {
  return body instanceof ReadableStream;
}

/**
 * Save one Drive file in the sandbox and return its path. Call it only
 * after the requester check.
 */
export async function saveDriveFile(
  ctx: GoogleToolContext,
  ref: FileReference,
  file: { name: string; size?: string | undefined },
): Promise<string> {
  const bytes = Number(file.size);
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new Error(`Google reported no size for "${file.name}".`);
  }
  if (bytes > MAX_FILE_GIB * GiB) {
    throw new PluginToolInputError(
      `"${file.name}" is larger than ${MAX_FILE_GIB} GiB, so it cannot be saved in the sandbox.`,
    );
  }
  const response = await googleFileRequest(ctx, ref, {
    // The default `Accept: application/json` does not fit a file download.
    headers: { Accept: "*/*" },
    operation: "google.drive.file.download",
    path: `/drive/v3/files/${ref.fileId}`,
    query: { alt: "media", supportsAllDrives: "true" },
    responseBody: "stream",
  });
  if (!isByteStream(response.body)) {
    throw new Error("Google returned no file content.");
  }

  const name =
    posix
      .basename(file.name)
      .replace(/[^\w.-]+/g, "_")
      .replace(/^\.+/, "") || "file";
  const path = `${ctx.sandbox.root}/google-files/${ref.fileId}/${name}`;
  await ctx.sandbox.writeFileStream({ bytes, content: response.body, path });
  return path;
}
