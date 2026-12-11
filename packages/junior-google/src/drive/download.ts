/**
 * Drive files that are not Google Docs, Sheets, or Slides, such as Office
 * files, PDFs, images, and videos. Their APIs cannot read them, so the tool
 * saves the file itself in the sandbox, where the agent can read it.
 *
 * The download streams to the sandbox in parts of at most `PART_BYTES`, so
 * the host never holds a whole file in memory.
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
const JOIN_PARTS_SCRIPT =
  'set -eu; out=$1; parts=$2; shift 2; cat -- "$@" > "$out"; rm -rf -- "$parts"';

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
  const partsDir = `${directory}/.parts`;
  const name =
    posix
      .basename(file.name)
      .replace(/[^\w.-]+/g, "_")
      .replace(/^\.+/, "") || "file";
  const path = `${directory}/${name}`;
  await ctx.sandbox.run({ args: ["-p", "--", partsDir], cmd: "mkdir" });

  const parts: string[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let total = 0;
  const flush = async () => {
    const partPath = `${partsDir}/${String(parts.length).padStart(5, "0")}`;
    await ctx.sandbox.writeFile({
      content: Buffer.concat(pending),
      path: partPath,
    });
    parts.push(partPath);
    pending = [];
    pendingBytes = 0;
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
        // oxlint-disable-next-line no-await-in-loop -- Write the parts in order, one in memory at a time.
        await flush();
        chunk = chunk.subarray(take);
      }
      if (chunk.byteLength > 0) {
        pending.push(chunk);
        pendingBytes += chunk.byteLength;
      }
    }
    if (pendingBytes > 0 || parts.length === 0) await flush();
  } catch (error) {
    await ctx.sandbox.run({ args: ["-rf", "--", partsDir], cmd: "rm" });
    throw error;
  } finally {
    // Close the download when this stops early. After a full read this
    // does nothing.
    await reader.cancel().catch(() => undefined);
  }

  const joined = await ctx.sandbox.run({
    args: ["-c", JOIN_PARTS_SCRIPT, "sh", path, partsDir, ...parts],
    cmd: "sh",
  });
  if (joined.exitCode !== 0) {
    throw new Error(`Could not save "${file.name}": ${joined.stderr.trim()}`);
  }
  return path;
}
