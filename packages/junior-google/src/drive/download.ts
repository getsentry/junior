/**
 * Save Drive files that are not Docs, Sheets, or Slides in the sandbox. The
 * download streams in parts of at most `PART_BYTES`, and each part is
 * appended to the file as it lands. So the host holds one part at a time,
 * and the sandbox never holds the file twice.
 */
import { posix } from "node:path";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import type { GoogleToolContext } from "../google-api";
import { googleFileRequest, type FileReference } from "./files";

const GOOGLE_APPS_MIME_PREFIX = "application/vnd.google-apps.";
const PART_BYTES = 8 * 1024 * 1024;
/** Largest file that the tool saves in the sandbox. */
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;

// `cat` needs a shell only to redirect its output. Paths stay arguments.
const APPEND_PART_SCRIPT = 'set -eu; cat -- "$1" >> "$2"; rm -- "$1"';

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

function tooLarge(name: string): PluginToolInputError {
  return new PluginToolInputError(
    `"${name}" is larger than ${MAX_FILE_BYTES / 1024 / 1024 / 1024} GB, so it cannot be saved in the sandbox.`,
  );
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
  if (Number(file.size ?? 0) > MAX_FILE_BYTES) throw tooLarge(file.name);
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

  const directory = `${ctx.sandbox.root}/google-files/${ref.fileId}`;
  const name =
    posix
      .basename(file.name)
      .replace(/[^\w.-]+/g, "_")
      .replace(/^\.+/, "") || "file";
  const path = `${directory}/${name}`;
  const partPath = `${directory}/.part`;
  await ctx.sandbox.run({ args: ["-p", "--", directory], cmd: "mkdir" });
  // A file from an earlier read would otherwise get this one appended.
  await ctx.sandbox.run({ args: ["-f", "--", path], cmd: "rm" });

  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let total = 0;
  const flush = async () => {
    await ctx.sandbox.writeFile({
      content: Buffer.concat(pending),
      path: partPath,
    });
    pending = [];
    pendingBytes = 0;
    const appended = await ctx.sandbox.run({
      args: ["-c", APPEND_PART_SCRIPT, "sh", partPath, path],
      cmd: "sh",
    });
    if (appended.exitCode !== 0) {
      throw new Error(
        `Could not save "${file.name}": ${appended.stderr.trim()}`,
      );
    }
  };
  const reader = response.body.getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- A stream reader gives each chunk after the one before.
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FILE_BYTES) throw tooLarge(file.name);
      let chunk = value;
      while (pendingBytes + chunk.byteLength >= PART_BYTES) {
        const take = PART_BYTES - pendingBytes;
        pending.push(chunk.subarray(0, take));
        pendingBytes += take;
        // oxlint-disable-next-line no-await-in-loop -- Append the parts in order, one in memory at a time.
        await flush();
        chunk = chunk.subarray(take);
      }
      if (chunk.byteLength > 0) {
        pending.push(chunk);
        pendingBytes += chunk.byteLength;
      }
    }
    if (pendingBytes > 0 || total === 0) await flush();
  } catch (error) {
    await ctx.sandbox.run({ args: ["-f", "--", path, partPath], cmd: "rm" });
    throw error;
  } finally {
    // Close the download when this stops early. After a full read this
    // does nothing.
    await reader.cancel().catch(() => undefined);
  }
  return path;
}
