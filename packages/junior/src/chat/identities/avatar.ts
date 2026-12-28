import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { JuniorDatabase } from "@/db/db";
import { juniorIdentities } from "@/db/schema";
import { GOOGLE_IDENTITY_PROVIDER } from "@/records/identity";

const AVATAR_HOSTS: Record<string, readonly string[]> = {
  slack: ["avatars.slack-edge.com"],
  [GOOGLE_IDENTITY_PROVIDER]: ["googleusercontent.com"],
};
const AVATAR_PROVIDERS = Object.keys(AVATAR_HOSTS);

export const AVATAR_WIDTH = 128;

type AvatarIdentityRow = {
  avatarUrl: string | null;
  identityId: string;
  userId: string | null;
};

export function parseAvatarUrl(
  value: string | null | undefined,
  provider: string,
): string | undefined {
  const hosts = AVATAR_HOSTS[provider];
  if (!hosts || !value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  return hosts.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  )
    ? url.href
    : undefined;
}

function avatarVersion(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16);
}

export const AVATAR_PATH_PREFIX = "/api/people/avatars/";

function avatarPath(identityId: string, avatarUrl: string): string {
  return `${AVATAR_PATH_PREFIX}${encodeURIComponent(identityId)}?v=${avatarVersion(avatarUrl)}`;
}

export function hasUserPhoto(
  identities: Record<"avatarUrl" | "kind" | "provider", AnyPgColumn>,
) {
  return and(
    eq(identities.kind, "user"),
    inArray(identities.provider, AVATAR_PROVIDERS),
    isNotNull(identities.avatarUrl),
  );
}

export async function readUserAvatarUrls(
  db: JuniorDatabase,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({
      avatarUrl: juniorIdentities.avatarUrl,
      identityId: juniorIdentities.id,
      provider: juniorIdentities.provider,
      updatedAt: juniorIdentities.updatedAt,
      userId: juniorIdentities.userId,
    })
    .from(juniorIdentities)
    .where(
      and(
        inArray(juniorIdentities.userId, [...new Set(userIds)]),
        hasUserPhoto(juniorIdentities),
      ),
    );
  return userAvatarUrlsFromIdentities(rows);
}

export function userAvatarUrlsFromIdentities(
  rows: readonly (AvatarIdentityRow & { provider: string; updatedAt: Date })[],
): Map<string, string> {
  const rank = (row: (typeof rows)[number]) =>
    AVATAR_PROVIDERS.indexOf(row.provider);
  const ranked = rows
    .filter((row) => rank(row) >= 0)
    .sort(
      (left, right) =>
        rank(left) - rank(right) ||
        right.updatedAt.getTime() - left.updatedAt.getTime(),
    );
  const avatars = new Map<string, string>();
  for (const row of ranked) {
    if (row.userId && row.avatarUrl && !avatars.has(row.userId)) {
      avatars.set(row.userId, avatarPath(row.identityId, row.avatarUrl));
    }
  }
  return avatars;
}

export type JoinedUserPhoto = {
  avatarUrl: string | null;
  identityId: string | null;
  provider: string | null;
  updatedAt: Date | null;
};

export function userAvatarUrlsFromJoinedPhotos(
  rows: readonly { photo: JoinedUserPhoto | null; userId: string | null }[],
): Map<string, string> {
  return userAvatarUrlsFromIdentities(
    rows.flatMap(({ photo, userId }) =>
      photo?.identityId && photo.provider && photo.updatedAt
        ? [
            {
              avatarUrl: photo.avatarUrl,
              identityId: photo.identityId,
              provider: photo.provider,
              updatedAt: photo.updatedAt,
              userId,
            },
          ]
        : [],
    ),
  );
}

export function identityAvatarUrl(
  row: AvatarIdentityRow,
  userAvatarUrls: ReadonlyMap<string, string>,
): string | undefined {
  if (row.userId) return userAvatarUrls.get(row.userId);
  return row.avatarUrl ? avatarPath(row.identityId, row.avatarUrl) : undefined;
}

export async function readAvatarFetch(
  db: JuniorDatabase,
  identityId: string,
): Promise<{ hosts: readonly string[]; url: string } | undefined> {
  const [row] = await db
    .select({
      avatarUrl: juniorIdentities.avatarUrl,
      provider: juniorIdentities.provider,
    })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.id, identityId),
        eq(juniorIdentities.kind, "user"),
      ),
    )
    .limit(1);
  const url = row ? parseAvatarUrl(row.avatarUrl, row.provider) : undefined;
  const hosts = row && AVATAR_HOSTS[row.provider];
  return url && hosts ? { hosts, url } : undefined;
}
