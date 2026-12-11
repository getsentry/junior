/**
 * Word, PowerPoint, and Excel files stored in Drive. Docs, Sheets, and
 * Slides open them with a normal Docs, Sheets, or Slides link, but their
 * APIs cannot read them, and Drive cannot export them. So the tool saves
 * the file itself in the sandbox, where the agent can read it.
 */
import { posix } from "node:path";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import type { GoogleToolContext } from "../google-api";
import { googleFileRequest, type FileReference } from "./files";

const OFFICE_EXTENSIONS: Partial<Record<string, string>> = {
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
};

/** Largest Office file that the tool saves in the sandbox. */
const MAX_OFFICE_FILE_BYTES = 50 * 1024 * 1024;

/** Return the file extension of an Office MIME type, or undefined. */
export function officeFileExtension(mimeType: string): string | undefined {
  return OFFICE_EXTENSIONS[mimeType];
}

/**
 * Save one Office file in the sandbox and return its path. Call it only
 * after the requester check.
 */
export async function saveOfficeFile(
  ctx: GoogleToolContext,
  ref: FileReference,
  file: { extension: string; name: string; size?: string | undefined },
): Promise<string> {
  // The download is held in memory, so check the size that Drive reports
  // first.
  if (Number(file.size ?? 0) > MAX_OFFICE_FILE_BYTES) {
    throw new PluginToolInputError(
      `"${file.name}" is larger than ${MAX_OFFICE_FILE_BYTES / 1024 / 1024} MB, so it cannot be read. Ask for a smaller export, such as a PDF.`,
    );
  }
  const response = await googleFileRequest(ctx, ref, {
    // The default `Accept: application/json` does not fit a file download.
    headers: { Accept: "*/*" },
    operation: "google.drive.file.download",
    path: `/drive/v3/files/${ref.fileId}`,
    query: { alt: "media", supportsAllDrives: "true" },
    responseBody: "bytes",
  });
  if (!(response.body instanceof Uint8Array)) {
    throw new Error("Google returned no file content.");
  }
  const directory = `${ctx.sandbox.root}/google-files/${ref.fileId}`;
  const stem = posix.basename(file.name).replace(/[^\w.-]+/g, "_");
  const name = stem.toLowerCase().endsWith(`.${file.extension}`)
    ? stem
    : `${stem}.${file.extension}`;
  const path = `${directory}/${name}`;
  await ctx.sandbox.run({ args: ["-p", "--", directory], cmd: "mkdir" });
  await ctx.sandbox.writeFile({ content: response.body, path });
  return path;
}
