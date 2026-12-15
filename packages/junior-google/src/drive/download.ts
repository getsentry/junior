import { posix } from "node:path";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import type { GoogleToolContext } from "../google-api";
import { googleFileRequest, type FileReference } from "./files";

const GOOGLE_APPS_MIME_PREFIX = "application/vnd.google-apps.";
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;

export function isDriveBinaryFile(mimeType: string): boolean {
  return !mimeType.startsWith(GOOGLE_APPS_MIME_PREFIX);
}

function isByteStream(body: unknown): body is ReadableStream<Uint8Array> {
  return body instanceof ReadableStream;
}

function tooLarge(name: string): PluginToolInputError {
  return new PluginToolInputError(
    `"${name}" is larger than ${MAX_FILE_BYTES / 1024 / 1024 / 1024} GB, so it cannot be saved in the sandbox.`,
  );
}

export async function saveDriveFile(
  ctx: GoogleToolContext,
  ref: FileReference,
  file: { name: string; size?: string | undefined },
): Promise<string> {
  const bytes = Number(file.size);
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new Error(`Google reported no size for "${file.name}".`);
  }
  if (bytes > MAX_FILE_BYTES) throw tooLarge(file.name);
  const response = await googleFileRequest(ctx, ref, {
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
