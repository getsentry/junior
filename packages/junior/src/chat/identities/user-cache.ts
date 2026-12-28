import type { StateAdapter } from "chat";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import {
  CACHE_LOAD_TIMEOUT_MS,
  type PluginLinkedHandleLookup,
  untilAborted,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { cacheKeyPrefix, createCache } from "@/chat/state/cache";
import type { JuniorDatabase } from "@/db/db";
import { juniorIdentities, juniorUsers } from "@/db/schema";

const USER_TTL_MS = 24 * 60 * 60 * 1000;
const MISSING_TTL_MS = 60 * 1000;
const LINKED_HANDLE_TTL_MS = 60 * 60 * 1000;
const SETTLE_MS = 10 * 1000;
export const USER_CACHE_NAMESPACE = "identities";

const cachedUserSchema = z.object({
  identities: z.array(
    z.object({
      avatarUrl: z.string().nullable(),
      displayName: z.string().nullable(),
      handle: z.string().nullable(),
      id: z.string(),
      provider: z.string(),
      providerSubjectId: z.string(),
      providerTenantId: z.string(),
      updatedAt: z.coerce.date(),
    }),
  ),
  user: z.object({
    displayName: z.string().nullable(),
    id: z.string(),
    isAdmin: z.boolean(),
    primaryEmail: z.string(),
  }),
});

type CachedUser = z.infer<typeof cachedUserSchema>;

const versionSchema = z.object({
  token: z.string(),
  writtenAtMs: z.number(),
});

function versionKey(userId: string): string {
  return `${cacheKeyPrefix(USER_CACHE_NAMESPACE)}version:${userId}`;
}

const LINKED_HANDLE_VERSION_KEY = `${cacheKeyPrefix(USER_CACHE_NAMESPACE)}linked-handle-version`;

function cache(app: { state: StateAdapter }) {
  return createCache(app.state, USER_CACHE_NAMESPACE);
}

async function readVersion(app: { state: StateAdapter }, key: string) {
  const state = app.state;
  const stored = versionSchema.safeParse(await state.get(key));
  if (stored.success) return stored.data;
  const created = { token: randomUUID(), writtenAtMs: 0 };
  if (await state.setIfNotExists(key, created, 2 * USER_TTL_MS)) return created;
  return versionSchema.parse(await state.get(key));
}

async function writeVersion(
  app: { state: StateAdapter },
  key: string,
): Promise<void> {
  await app.state.set(
    key,
    { token: randomUUID(), writtenAtMs: Date.now() },
    2 * USER_TTL_MS,
  );
}

function isSettled(version: z.infer<typeof versionSchema>): boolean {
  return Date.now() - version.writtenAtMs >= SETTLE_MS;
}

async function loadUser(
  db: JuniorDatabase,
  userId: string,
): Promise<CachedUser | null> {
  const rows = await db
    .select({
      avatarUrl: juniorIdentities.avatarUrl,
      displayName: juniorIdentities.displayName,
      handle: juniorIdentities.handle,
      identityId: juniorIdentities.id,
      provider: juniorIdentities.provider,
      providerSubjectId: juniorIdentities.providerSubjectId,
      providerTenantId: juniorIdentities.providerTenantId,
      updatedAt: juniorIdentities.updatedAt,
      userDisplayName: juniorUsers.displayName,
      userId: juniorUsers.id,
      userIsAdmin: juniorUsers.isAdmin,
      userPrimaryEmail: juniorUsers.primaryEmail,
    })
    .from(juniorUsers)
    .leftJoin(
      juniorIdentities,
      and(
        eq(juniorIdentities.userId, juniorUsers.id),
        eq(juniorIdentities.kind, "user"),
      ),
    )
    .where(eq(juniorUsers.id, userId))
    .orderBy(
      asc(juniorIdentities.provider),
      asc(juniorIdentities.providerTenantId),
      asc(juniorIdentities.providerSubjectId),
    );
  const first = rows[0];
  if (!first) return null;
  return {
    identities: rows.flatMap((row) =>
      row.identityId &&
      row.provider &&
      row.providerSubjectId &&
      row.providerTenantId !== null &&
      row.updatedAt
        ? [
            {
              avatarUrl: row.avatarUrl,
              displayName: row.displayName,
              handle: row.handle,
              id: row.identityId,
              provider: row.provider,
              providerSubjectId: row.providerSubjectId,
              providerTenantId: row.providerTenantId,
              updatedAt: row.updatedAt,
            },
          ]
        : [],
    ),
    user: {
      displayName: first.userDisplayName,
      id: first.userId,
      isAdmin: first.userIsAdmin,
      primaryEmail: first.userPrimaryEmail,
    },
  };
}

async function readCachedUser(
  app: { state: StateAdapter },
  db: JuniorDatabase,
  userId: string,
): Promise<CachedUser | undefined> {
  const version = await readVersion(app, versionKey(userId));
  if (!isSettled(version)) return (await loadUser(db, userId)) ?? undefined;
  const cached = await cache(app).getOrLoad(
    `user:${userId}:${version.token}`,
    async () => {
      const value = await loadUser(db, userId);
      return { value, ttlMs: value ? USER_TTL_MS : MISSING_TTL_MS };
    },
  );
  return cached ? cachedUserSchema.parse(cached) : undefined;
}

export async function readCachedUserByEmail(
  app: { state: StateAdapter },
  db: JuniorDatabase,
  normalizedEmail: string,
): Promise<CachedUser | undefined> {
  const userId = await cache(app).getOrLoad(
    emailKey(normalizedEmail),
    async () => {
      const rows = await db
        .select({ id: juniorUsers.id })
        .from(juniorUsers)
        .where(eq(juniorUsers.primaryEmailNormalized, normalizedEmail))
        .limit(1);
      const id = rows[0]?.id ?? null;
      return id ? { value: id, ttlMs: USER_TTL_MS } : { value: null };
    },
  );
  return userId ? await readCachedUser(app, db, userId) : undefined;
}

function emailKey(normalizedEmail: string): string {
  return `email:${normalizedEmail}`;
}

export async function readCachedUserByIdentityId(
  app: { state: StateAdapter },
  db: JuniorDatabase,
  identityId: string,
): Promise<CachedUser | undefined> {
  const userId = await cache(app).getOrLoad(
    `identity:${identityId}`,
    async () => {
      const rows = await db
        .select({ userId: juniorIdentities.userId })
        .from(juniorIdentities)
        .where(
          and(
            eq(juniorIdentities.id, identityId),
            eq(juniorIdentities.kind, "user"),
          ),
        )
        .limit(1);
      const id = rows[0]?.userId ?? null;
      return { value: id, ttlMs: id ? USER_TTL_MS : MISSING_TTL_MS };
    },
  );
  return userId ? await readCachedUser(app, db, userId) : undefined;
}

export async function clearCachedIdentityUser(
  app: { state: StateAdapter },
  identityId: string,
): Promise<void> {
  await cache(app).delete(`identity:${identityId}`);
}

export async function readCachedLinkedHandle(
  app: { state: StateAdapter },
  lookup: {
    provider: string;
    providers: string[];
    query: string;
    teamId: string;
  },
  load: () => Promise<PluginLinkedHandleLookup>,
): Promise<PluginLinkedHandleLookup> {
  const version = await readVersion(app, LINKED_HANDLE_VERSION_KEY);
  const settled = isSettled(version);
  const lookupHash = createHash("sha256")
    .update(
      JSON.stringify([
        lookup.teamId,
        [...lookup.providers].sort(),
        lookup.query,
      ]),
    )
    .digest("hex");
  return await cache(app).getOrLoad<PluginLinkedHandleLookup>(
    `linked-handle:${lookup.provider}:${version.token}:${lookupHash}`,
    async () => {
      const value = await untilAborted(
        load(),
        AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
      );
      return value.status === "found" && settled
        ? { value, ttlMs: LINKED_HANDLE_TTL_MS, staleIfError: true }
        : { value };
    },
  );
}

export async function clearCachedUser(
  app: { state: StateAdapter },
  userId: string,
): Promise<void> {
  await writeVersion(app, versionKey(userId));
}

export async function clearCachedLinkedHandles(app: {
  state: StateAdapter;
}): Promise<void> {
  await writeVersion(app, LINKED_HANDLE_VERSION_KEY);
}
