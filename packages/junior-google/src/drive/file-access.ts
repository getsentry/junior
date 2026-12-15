import { PluginToolInputError } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { emailDomain } from "../config";
import {
  readGoogleFileMetadata,
  requireFileType,
  resourceKeyHeaders,
  type FileReference,
  type GoogleFileType,
} from "./files";
import { driveQueryString, namedQuery } from "./queries";
import {
  googleApiError,
  googleApiRequest,
  requesterEmail,
  type GoogleToolContext,
} from "../google-api";

interface CheckedFile {
  driveId?: string | undefined;
  id: string;
  name: string;
  owners?: { emailAddress?: string | undefined }[] | undefined;
  resourceKey?: string | undefined;
}

type DriveContext = Pick<GoogleToolContext, "egress">;

const fileIdsSchema = z.object({
  files: z.array(z.object({ id: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});
const MAX_LIST_PAGES = 5;

async function queryFindsFile(
  ctx: DriveContext,
  file: CheckedFile,
  terms: string,
): Promise<boolean> {
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Each page needs the page token from the page before.
    const response = await googleApiRequest(ctx, {
      headers: file.resourceKey
        ? resourceKeyHeaders({ fileId: file.id, resourceKey: file.resourceKey })
        : {},
      operation: "google.drive.files.list",
      path: "/drive/v3/files",
      query: {
        corpora: "allDrives",
        fields: "nextPageToken,files(id)",
        includeItemsFromAllDrives: "true",
        pageSize: "100",
        q: `name = ${driveQueryString(file.name)} and trashed = false and ${terms}`,
        supportsAllDrives: "true",
        ...(pageToken ? { pageToken } : undefined),
      },
    });
    if (response.status === 400) return false;
    if (response.status !== 200) {
      throw googleApiError("google.drive.files.list", response);
    }
    const body = fileIdsSchema.parse(response.body);
    if (body.files.some((item) => item.id === file.id)) return true;
    pageToken = body.nextPageToken;
    if (!pageToken) return false;
  }
  return false;
}

export async function personCanOpenFile(
  ctx: DriveContext,
  email: string,
  file: CheckedFile,
  allowedDomains: string[],
): Promise<boolean> {
  const person = email.toLowerCase();
  const domain = emailDomain(person);
  const domainOwned =
    !!domain &&
    allowedDomains.includes(domain) &&
    !file.driveId &&
    (file.owners ?? []).some(
      (owner) =>
        !!owner.emailAddress && emailDomain(owner.emailAddress) === domain,
    );
  const checks = await Promise.all([
    queryFindsFile(ctx, file, namedQuery(person)),
    queryFindsFile(
      ctx,
      file,
      "(visibility = 'anyoneWithLink' or visibility = 'anyoneCanFind')",
    ),
    domainOwned
      ? queryFindsFile(
          ctx,
          file,
          "(visibility = 'domainWithLink' or visibility = 'domainCanFind')",
        )
      : false,
  ]);
  return checks.some(Boolean);
}

export async function readRequesterFileMetadata(
  ctx: GoogleToolContext,
  ref: FileReference,
) {
  const metadata = await readGoogleFileMetadata(ctx, ref);
  const requester = await requesterEmail(ctx);
  if (!requester) {
    throw new PluginToolInputError(
      "The requester's email is unknown, so the tool cannot check that they may open this file. No change to the call can fix this.",
    );
  }
  if (
    !(await personCanOpenFile(
      ctx,
      requester,
      { ...metadata, resourceKey: ref.resourceKey },
      ctx.allowedDomains,
    ))
  ) {
    throw new PluginToolInputError(
      `Only people who can open this file can ask you to read it, and ${requester} cannot. Access through a Google group is not checked: the owner must share it with ${requester}, with their domain, or with anyone who has the link.`,
    );
  }
  return metadata;
}

export async function readRequesterFile(
  ctx: GoogleToolContext,
  ref: FileReference,
  types: readonly GoogleFileType[],
) {
  return requireFileType(await readRequesterFileMetadata(ctx, ref), types);
}
