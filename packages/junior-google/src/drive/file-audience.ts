import type {
  Audience,
  GuardianContext,
  GuardianResult,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { emailDomain, readGoogleConfig } from "../config";
import { googleApiRequest } from "../google-api";
import { parseFileReference, resourceKeyHeaders } from "./files";

const MAX_PERMISSION_PAGES = 10;
const MAX_OUTSIDERS = 5;
const OWNER_ROLES = new Set(["owner", "organizer"]);

const permissionsSchema = z.object({
  nextPageToken: z.string().optional(),
  permissions: z
    .array(
      z.object({
        domain: z.string().optional(),
        emailAddress: z.string().optional(),
        role: z.string().optional(),
        type: z.string(),
      }),
    )
    .default([]),
});

type Permission = z.infer<typeof permissionsSchema>["permissions"][number];

interface FileReaders {
  audience: Audience;
  outsiders?: string[];
  owned?: boolean;
}

function outsideReader(
  permission: Permission,
  allowedDomains: readonly string[],
): string | undefined {
  if (permission.type === "anyone") return "anyone with the link";
  if (permission.type === "group") {
    return `the group ${permission.emailAddress ?? "with no address"}`;
  }
  const domain =
    permission.type === "domain"
      ? permission.domain?.toLowerCase()
      : permission.emailAddress && emailDomain(permission.emailAddress);
  if (domain && allowedDomains.includes(domain)) return undefined;
  return `people at ${domain || "an unknown domain"}`;
}

async function fileReaders(
  ctx: GuardianContext,
  value: string,
): Promise<FileReaders> {
  const allowedDomains = readGoogleConfig()?.allowedDomains;
  if (!allowedDomains) return { audience: "world" };
  try {
    const ref = parseFileReference(value);
    const permissions: Permission[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PERMISSION_PAGES; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- Each page needs the page token from the page before.
      const response = await googleApiRequest(ctx, {
        headers: resourceKeyHeaders(ref),
        operation: "google.drive.permissions.list",
        path: `/drive/v3/files/${ref.fileId}/permissions`,
        query: {
          fields: "nextPageToken,permissions(domain,emailAddress,role,type)",
          pageSize: "100",
          supportsAllDrives: "true",
          ...(pageToken ? { pageToken } : undefined),
        },
      });
      if (response.status !== 200) return { audience: "world" };
      const body = permissionsSchema.parse(response.body);
      permissions.push(...body.permissions);
      pageToken = body.nextPageToken;
      if (!pageToken) break;
    }
    const outsiders = [
      ...new Set(
        permissions.flatMap(
          (permission) => outsideReader(permission, allowedDomains) ?? [],
        ),
      ),
    ];
    if (outsiders.length === 0) {
      return { audience: pageToken ? "world" : "internal" };
    }
    const others = outsiders.length > MAX_OUTSIDERS || pageToken;
    return {
      audience: "world",
      outsiders: [
        ...outsiders.slice(0, MAX_OUTSIDERS),
        ...(others ? ["others"] : []),
      ],
      owned: permissions.some(
        (permission) =>
          OWNER_ROLES.has(permission.role ?? "") &&
          !outsideReader(permission, allowedDomains),
      ),
    };
  } catch {
    return { audience: "world" };
  }
}

export async function fileGuardian(
  noun: string,
  value: string,
  ctx: GuardianContext,
): Promise<GuardianResult> {
  let fileId: string;
  try {
    fileId = parseFileReference(value).fileId;
  } catch {
    return { target: `${noun} ${value}`, audience: "world" };
  }
  const { audience, outsiders, owned } = await fileReaders(ctx, value);
  const file = `${owned ? "the organization's own " : ""}${noun} ${fileId}`;
  return {
    target: outsiders ? `${file}, shared with ${outsiders.join(", ")}` : file,
    audience,
  };
}
