import { posix } from "node:path";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import type { GoogleToolContext } from "../google-api";
import { googleFileRequest, type FileReference } from "./files";

const GOOGLE_APPS_MIME_PREFIX = "application/vnd.google-apps.";
const GiB = 1024 * 1024 * 1024;
const MAX_FILE_GIB = 2;

export function isDriveBinaryFile(mimeType: string): boolean {
  return !mimeType.startsWith(GOOGLE_APPS_MIME_PREFIX);
}

function isByteStream(body: unknown): body is ReadableStream<Uint8Array> {
  return body instanceof ReadableStream;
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
  if (bytes > MAX_FILE_GIB * GiB) {
    throw new PluginToolInputError(
      `"${file.name}" is larger than ${MAX_FILE_GIB} GiB, so it cannot be saved in the sandbox.`,
    );
  }
  const name =
    posix
      .basename(file.name)
      .replace(/[^\w.-]+/g, "_")
      .replace(/^\.+/, "") || "file";
  const path = `${ctx.sandbox.root}/google-files/${ref.fileId}/${name}`;
  await ctx.sandbox.writeFileStream({
    bytes,
    open: async () => {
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
      return response.body;
    },
    path,
  });
  return path;
}
