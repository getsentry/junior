import { PluginToolInputError } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GoogleOperation } from "../credentials";
import type { EditableFile } from "./editable-file";
import {
  googleApiError,
  googleApiRequest,
  type GoogleToolContext,
} from "../google-api";

const FILE_TYPES = {
  document: {
    label: "Google Doc",
    linkRoot: "document",
    mimeType: "application/vnd.google-apps.document",
  },
  presentation: {
    label: "Google Slides presentation",
    linkRoot: "presentation",
    mimeType: "application/vnd.google-apps.presentation",
  },
  spreadsheet: {
    label: "Google Sheet",
    linkRoot: "spreadsheets",
    mimeType: "application/vnd.google-apps.spreadsheet",
  },
} as const;

export type GoogleFileType = keyof typeof FILE_TYPES;

export const GOOGLE_FILE_TYPES = Object.keys(FILE_TYPES) as GoogleFileType[];

export function googleFileMimeType(type: GoogleFileType): string {
  return FILE_TYPES[type].mimeType;
}

export function googleFileType(mimeType: string): GoogleFileType | undefined {
  return GOOGLE_FILE_TYPES.find(
    (type) => FILE_TYPES[type].mimeType === mimeType,
  );
}

export function googleFileLinkRoot(type: GoogleFileType): string {
  return FILE_TYPES[type].linkRoot;
}

export function googleLinkFileType(url: URL): GoogleFileType | undefined {
  const root = url.pathname.split("/")[1];
  return GOOGLE_FILE_TYPES.find((type) => FILE_TYPES[type].linkRoot === root);
}

export function fileReferenceSchema(name: string) {
  return z
    .string()
    .trim()
    .min(10)
    .max(2048)
    .describe(
      `${name} link, or a file id from searchGoogleFiles. Keep the full link for files shared by link: it can carry a resource key that Google needs.`,
    );
}

export const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;

export interface FileReference {
  fileId: string;
  resourceKey?: string;
}

export function parseFileReference(value: string): FileReference {
  let fileId = value;
  let resourceKey: string | undefined;
  if (value.startsWith("https://") || value.startsWith("http://")) {
    const url = URL.parse(value);
    fileId =
      url?.pathname.match(/\/d\/([^/]+)/)?.[1] ??
      url?.searchParams.get("id") ??
      "";
    resourceKey = url?.searchParams.get("resourcekey") ?? undefined;
  }
  if (!FILE_ID_PATTERN.test(fileId)) {
    throw new PluginToolInputError(
      "Use a Google Docs, Sheets, or Slides link, or a file id from searchGoogleFiles.",
    );
  }
  return { fileId, ...(resourceKey ? { resourceKey } : undefined) };
}

export function resourceKeyHeaders(
  file: FileReference,
): Record<string, string> {
  return file.resourceKey
    ? { "X-Goog-Drive-Resource-Keys": `${file.fileId}/${file.resourceKey}` }
    : {};
}

export async function googleFileRequest(
  ctx: GoogleToolContext,
  file: FileReference,
  input: {
    body?: unknown;
    editable?: EditableFile;
    headers?: Record<string, string>;
    operation: GoogleOperation;
    path: string;
    query?: Record<string, string | string[]>;
    responseBody?: "stream";
  },
): Promise<{ body: unknown; status: number }> {
  const response = await googleApiRequest(ctx, {
    ...input,
    headers: { ...input.headers, ...resourceKeyHeaders(file) },
  });
  if (response.status === 404) {
    throw new PluginToolInputError(
      `Your Google account (${ctx.accountEmail}) cannot open this file. Ask the owner to share it with that account, or to share it with anyone who has the link.`,
    );
  }
  if (response.status !== 200) {
    throw googleApiError(input.operation, response);
  }
  return response;
}

const driveFileSchema = z.object({
  capabilities: z.object({ canEdit: z.boolean().optional() }).optional(),
  driveId: z.string().optional(),
  id: z.string(),
  mimeType: z.string(),
  modifiedTime: z.string().optional(),
  name: z.string(),
  owners: z.array(z.object({ emailAddress: z.string().optional() })).optional(),
  size: z.string().optional(),
  webViewLink: z.string().optional(),
});

export async function readGoogleFileMetadata(
  ctx: GoogleToolContext,
  file: FileReference,
) {
  const response = await googleFileRequest(ctx, file, {
    operation: "google.drive.file.get",
    path: `/drive/v3/files/${file.fileId}`,
    query: {
      fields:
        "capabilities(canEdit),driveId,id,mimeType,modifiedTime,name,owners(emailAddress),size,webViewLink",
      supportsAllDrives: "true",
    },
  });
  return driveFileSchema.parse(response.body);
}

export function requireFileType<T extends { mimeType: string; name: string }>(
  metadata: T,
  types: readonly GoogleFileType[],
): T & { type: GoogleFileType } {
  const type = googleFileType(metadata.mimeType);
  if (!type || !types.includes(type)) {
    const expected = types.map((item) => FILE_TYPES[item].label).join(" or ");
    throw new PluginToolInputError(
      `"${metadata.name}" is not a ${expected} (${metadata.mimeType}). Use the link or file id of a ${expected}.`,
    );
  }
  return { ...metadata, type };
}

export function fileOutputFields(file: {
  modifiedTime?: string | undefined;
  webViewLink?: string | undefined;
}) {
  return {
    ...(file.modifiedTime ? { modified_at: file.modifiedTime } : undefined),
    ...(file.webViewLink ? { url: file.webViewLink } : undefined),
  };
}

export const MAX_CONTENT_CHARS = 100_000;
