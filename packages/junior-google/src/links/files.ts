import type {
  ObjectAnnotation,
  ObjectLinkContext,
  PluginObjectLinkDefinition,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readGoogleConfig } from "../config";
import {
  FILE_ID_PATTERN,
  GOOGLE_FILE_TYPES,
  googleFileLinkRoot,
  googleFileType,
  googleLinkFileType,
  resourceKeyHeaders,
  type FileReference,
  type GoogleFileType,
} from "../drive/files";
import { personCanOpenFile } from "../drive/file-access";
import { googleApiError, googleApiRequest } from "../google-api";
import { docSummary } from "./summary";

const DISPLAY_TYPES = {
  document: "Google Doc",
  presentation: "Google Slides",
  spreadsheet: "Google Sheet",
} as const satisfies Record<GoogleFileType, string>;

const linkedFileSchema = z.object({
  driveId: z.string().optional(),
  id: z.string(),
  mimeType: z.string(),
  modifiedTime: z.string().optional(),
  name: z.string(),
  owners: z
    .array(
      z.object({
        displayName: z.string().optional(),
        emailAddress: z.string().optional(),
      }),
    )
    .optional(),
  thumbnailLink: z.string().optional(),
  trashed: z.boolean().optional(),
});

type LinkedFile = z.infer<typeof linkedFileSchema>;

type ViewerReadContext = Pick<ObjectLinkContext, "egress" | "viewer">;

const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
const SHORTCUT_MIME_TYPE = "application/vnd.google-apps.shortcut";

const MIME_LABELS: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.google-apps.drawing": "Google Drawing",
  "application/vnd.google-apps.folder": "Google Drive folder",
  "application/vnd.google-apps.form": "Google Form",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "PowerPoint presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    "Excel spreadsheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "Word document",
  "application/zip": "ZIP archive",
  "text/csv": "CSV file",
  "text/plain": "Text file",
};
const MIME_GROUP_LABELS: Record<string, string> = {
  audio: "Audio",
  image: "Image",
  video: "Video",
};

function mimeLabel(mimeType: string): string {
  return (
    MIME_LABELS[mimeType] ??
    MIME_GROUP_LABELS[mimeType.split("/")[0] ?? ""] ??
    "File"
  );
}

interface FileLink {
  accepts(mimeType: string): boolean;
  file: FileReference;
}

function fileLink(
  url: URL,
  fileId: string | null | undefined,
  accepts: FileLink["accepts"],
): FileLink | undefined {
  if (!fileId || !FILE_ID_PATTERN.test(fileId)) return undefined;
  const resourceKey = url.searchParams.get("resourcekey") ?? undefined;
  return {
    accepts: (mimeType) => mimeType !== SHORTCUT_MIME_TYPE && accepts(mimeType),
    file: { fileId, ...(resourceKey ? { resourceKey } : undefined) },
  };
}

function pathWithoutAccount(url: URL): string[] {
  const [root = "", ...rest] = url.pathname.split("/").slice(1);
  return rest[0] === "u" && /^\d+$/.test(rest[1] ?? "")
    ? [root, ...rest.slice(2)]
    : [root, ...rest];
}

function parseFileLink(url: URL): FileLink | undefined {
  const [root, segment, id] = pathWithoutAccount(url);
  if (url.hostname === "docs.google.com") {
    const type = googleLinkFileType(url);
    return type && segment === "d"
      ? fileLink(url, id, (mimeType) => googleFileType(mimeType) === type)
      : undefined;
  }
  if (root === "file" && segment === "d") {
    return fileLink(url, id, (mimeType) => mimeType !== FOLDER_MIME_TYPE);
  }
  if (root === "drive" && segment === "folders") {
    return fileLink(url, id, (mimeType) => mimeType === FOLDER_MIME_TYPE);
  }
  return url.pathname === "/open"
    ? fileLink(url, url.searchParams.get("id"), () => true)
    : undefined;
}

const FILE_READ_TTL_MS = 300_000;

async function fetchFile(
  ctx: ViewerReadContext,
  file: FileReference,
): Promise<LinkedFile | null> {
  const response = await googleApiRequest(ctx, {
    headers: resourceKeyHeaders(file),
    operation: "google.drive.file.get",
    path: `/drive/v3/files/${file.fileId}`,
    query: {
      fields:
        "driveId,id,mimeType,modifiedTime,name,owners(displayName,emailAddress),thumbnailLink,trashed",
      supportsAllDrives: "true",
    },
  });
  if (response.status === 403 || response.status === 404) return null;
  if (response.status !== 200) {
    throw googleApiError("google.drive.file.get", response);
  }
  return linkedFileSchema.parse(response.body);
}

function fitsLink(file: LinkedFile | null, link: FileLink): file is LinkedFile {
  return !!file && !file.trashed && link.accepts(file.mimeType);
}

async function readLinkedFile(
  ctx: ObjectLinkContext,
  link: FileLink,
  options?: { refresh: true },
): Promise<LinkedFile | undefined> {
  const { fileId, resourceKey } = link.file;
  const key = `drive-file:${fileId}:${resourceKey ?? ""}`;
  const file = ctx.cacheOnly
    ? ((await ctx.cache.get<LinkedFile | null>(key, { stale: true })) ?? null)
    : await ctx.cache.getOrLoad(
        key,
        async () => ({
          staleIfError: true,
          value: await fetchFile(ctx, link.file),
          ttlMs: FILE_READ_TTL_MS,
        }),
        options,
      );
  return fitsLink(file, link) ? file : undefined;
}

export async function readViewerFile(
  ctx: ViewerReadContext,
  link: FileLink,
  allowedDomains: string[],
): Promise<LinkedFile | undefined> {
  const file = await fetchFile(ctx, link.file);
  if (!fitsLink(file, link)) return undefined;
  return (await personCanOpenFile(
    ctx,
    ctx.viewer.email,
    { ...file, resourceKey: link.file.resourceKey },
    allowedDomains,
  ))
    ? file
    : undefined;
}

function thumbnailRef(file: LinkedFile, link: FileLink): string {
  const key = link.file.resourceKey;
  return key ? `${file.id}/${key}` : file.id;
}

export function thumbnailFileLink(ref: string): FileLink | undefined {
  const [fileId, resourceKey, extra] = ref.split("/");
  if (!fileId || !FILE_ID_PATTERN.test(fileId) || extra !== undefined) {
    return undefined;
  }
  return {
    accepts: (mimeType) =>
      mimeType !== FOLDER_MIME_TYPE && mimeType !== SHORTCUT_MIME_TYPE,
    file: { fileId, ...(resourceKey ? { resourceKey } : undefined) },
  };
}

async function canViewGoogleFileLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<boolean> {
  const config = readGoogleConfig();
  const link = parseFileLink(url);
  if (ctx.cacheOnly) return !!config && !!link;
  const file =
    config && link && (await readLinkedFile(ctx, link, { refresh: true }));
  return (
    !!file &&
    (await personCanOpenFile(
      ctx,
      ctx.viewer.email,
      { ...file, resourceKey: link.file.resourceKey },
      config.allowedDomains,
    ))
  );
}

async function resolveGoogleFileLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const link = parseFileLink(url);
  const file = link && (await readLinkedFile(ctx, link));
  if (!link || !file) return undefined;
  const type = googleFileType(file.mimeType);
  const summary =
    type === "document" && !ctx.cacheOnly
      ? await docSummary(ctx, link.file)
      : undefined;
  const modifiedAtMs = file.modifiedTime
    ? Date.parse(file.modifiedTime)
    : Number.NaN;
  const thumbnailUrl =
    !type && file.thumbnailLink
      ? ctx.imagePath(
          thumbnailRef(file, link),
          Number.isFinite(modifiedAtMs) ? String(modifiedAtMs) : undefined,
        )
      : undefined;
  const owner = file.owners?.[0];
  const ownerName = (owner?.displayName || owner?.emailAddress)?.trim();
  const title = file.name.trim() || "Untitled";
  return {
    kind: "object",
    objectType: "document",
    key: file.id,
    label: title.slice(0, 80),
    title: title.slice(0, 512),
    url: url.href,
    displayType: type ? DISPLAY_TYPES[type] : mimeLabel(file.mimeType),
    sourceUpdatedAt: file.modifiedTime,
    facts: {
      type: "document",
      summary,
      owner: ownerName?.slice(0, 160) || undefined,
      modifiedAt: file.modifiedTime,
      thumbnailUrl,
    },
  };
}

const GOOGLE_FILE_DISPLAY_TYPES = new Set<string>(Object.values(DISPLAY_TYPES));

export const googleFileLinks: PluginObjectLinkDefinition = {
  filters: [
    ...GOOGLE_FILE_TYPES.map(googleFileLinkRoot).flatMap((root) =>
      [`/${root}/d/`, `/${root}/u/`].map((pathPrefix) => ({
        host: "docs.google.com",
        pathPrefix,
      })),
    ),
    ...["/file/d/", "/file/u/", "/drive/folders/", "/drive/u/"].map(
      (pathPrefix) => ({ host: "drive.google.com", pathPrefix }),
    ),
    { host: "drive.google.com", path: "/open" },
  ],
  cacheOnlyReads: true,
  canView: canViewGoogleFileLink,
  objectTypes: ["document"],
  readTool: (object) =>
    object.displayType && GOOGLE_FILE_DISPLAY_TYPES.has(object.displayType)
      ? "readGoogleFile"
      : undefined,
  resolve: resolveGoogleFileLink,
};
