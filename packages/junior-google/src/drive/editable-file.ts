import { PluginToolInputError } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { emailDomain } from "../config";
import {
  googleFileRequest,
  parseFileReference,
  readGoogleFileMetadata,
  requireFileType,
  type FileReference,
} from "./files";
import { requesterEmail, type GoogleToolContext } from "../google-api";

const EDIT_ROLES = new Set(["owner", "organizer", "fileOrganizer", "writer"]);
const MAX_PERMISSION_PAGES = 10;

const FILE_NOUNS = { document: "Doc", presentation: "presentation" } as const;

type EditableFileType = keyof typeof FILE_NOUNS;

const permissionsSchema = z.object({
  nextPageToken: z.string().optional(),
  permissions: z
    .array(
      z.object({
        domain: z.string().optional(),
        emailAddress: z.string().optional(),
        role: z.string(),
        type: z.string(),
      }),
    )
    .default([]),
});

async function requireRequesterCanEdit(
  ctx: GoogleToolContext,
  ref: FileReference,
  noun: string,
): Promise<void> {
  const requester = await requesterEmail(ctx);
  if (!requester) {
    throw new PluginToolInputError(
      `The requester's email is unknown, so the tool cannot check that they may edit this ${noun}. No change to the call can fix this.`,
    );
  }
  const domain = emailDomain(requester);
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PERMISSION_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Each page needs the page token from the page before.
    const response = await googleFileRequest(ctx, ref, {
      operation: "google.drive.permissions.list",
      path: `/drive/v3/files/${ref.fileId}/permissions`,
      query: {
        fields: "nextPageToken,permissions(domain,emailAddress,role,type)",
        pageSize: "100",
        supportsAllDrives: "true",
        ...(pageToken ? { pageToken } : undefined),
      },
    });
    const body = permissionsSchema.parse(response.body);
    const canEdit = body.permissions.some(
      (permission) =>
        EDIT_ROLES.has(permission.role) &&
        ((permission.type === "user" &&
          permission.emailAddress?.toLowerCase() === requester) ||
          (permission.type === "domain" &&
            permission.domain?.toLowerCase() === domain) ||
          permission.type === "anyone"),
    );
    if (canEdit) return;
    pageToken = body.nextPageToken;
    if (!pageToken) break;
  }
  throw new PluginToolInputError(
    `Only people who can edit this ${noun} can ask you to change it, and ${requester} is not an editor. Access through a Google group is not checked: the owner must share the ${noun} with ${requester} as an editor.`,
  );
}

const CHECKED = Symbol("google.editable-file");

export interface EditableFile {
  ref: FileReference;
  title: string;
  webViewLink: string | undefined;
}

function checkedFile(file: EditableFile): EditableFile {
  return Object.freeze({ ...file, [CHECKED]: true });
}

export function isEditableFile(value: unknown): value is EditableFile {
  return (
    typeof value === "object" &&
    value !== null &&
    CHECKED in value &&
    value[CHECKED] === true
  );
}

export async function requireEditableFile(
  ctx: GoogleToolContext,
  file: string,
  type: EditableFileType,
): Promise<EditableFile> {
  const ref = parseFileReference(file);
  const metadata = await readGoogleFileMetadata(ctx, ref);
  if (metadata.capabilities?.canEdit !== true) {
    throw new PluginToolInputError(
      `Your Google account (${ctx.accountEmail}) cannot edit this file. Ask the owner to share it with that account as an editor.`,
    );
  }
  await requireRequesterCanEdit(ctx, ref, FILE_NOUNS[type]);
  requireFileType(metadata, [type]);
  return checkedFile({
    ref,
    title: metadata.name,
    webViewLink: metadata.webViewLink,
  });
}

export function newEditableFile(
  ref: FileReference,
  title: string,
): EditableFile {
  return checkedFile({ ref, title, webViewLink: undefined });
}
