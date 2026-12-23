import type { BaseContext } from "@/base-context";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  identitySchema,
  userSchema,
  type Actor,
  type Identity,
  type PluginUsers,
  type User,
} from "@sentry/junior-plugin-api";
import { findActorIdentityId } from "@/chat/identities/actor";
import { recognizeAccounts } from "@/chat/identities/trust";
import { readUserAvatarUrls } from "@/chat/identities/avatar";
import { normalizeIdentityEmail } from "@/chat/identities/identity";
import {
  clearCachedUser,
  readCachedUserByEmail,
  readCachedUserByIdentityId,
} from "@/chat/identities/user-cache";
import { juniorIdentities, juniorUsers } from "@/db/schema";
import type { JuniorDatabase } from "@/db/db";

type IdentityRow = Pick<
  typeof juniorIdentities.$inferSelect,
  | "displayName"
  | "handle"
  | "id"
  | "provider"
  | "providerSubjectId"
  | "providerTenantId"
>;
type UserRow = Pick<
  typeof juniorUsers.$inferSelect,
  "displayName" | "id" | "isAdmin" | "primaryEmail"
>;

function identityFromRow(row: IdentityRow): Identity {
  return identitySchema.parse({
    id: row.id,
    provider: row.provider,
    providerSubjectId: row.providerSubjectId,
    ...(row.providerTenantId
      ? { providerTenantId: row.providerTenantId }
      : undefined),
    ...(row.displayName ? { displayName: row.displayName } : undefined),
    ...(row.handle ? { handle: row.handle } : undefined),
  });
}

async function readUserById(
  db: JuniorDatabase,
  userRow: UserRow,
): Promise<User> {
  const identityRows = await db
    .select()
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.userId, userRow.id),
        eq(juniorIdentities.kind, "user"),
      ),
    )
    .orderBy(
      asc(juniorIdentities.provider),
      asc(juniorIdentities.providerTenantId),
      asc(juniorIdentities.providerSubjectId),
    );
  return userFromRows(userRow, identityRows);
}

function userFromRows(userRow: UserRow, identityRows: IdentityRow[]): User {
  return userSchema.parse({
    email: userRow.primaryEmail,
    id: userRow.id,
    identities: identityRows.map(identityFromRow),
    ...(userRow.displayName ? { displayName: userRow.displayName } : undefined),
    ...(userRow.isAdmin ? { isAdmin: true } : undefined),
  });
}

async function readUserByNormalizedEmail(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  normalizedEmail: string,
): Promise<User | undefined> {
  const cached = await readCachedUserByEmail(app, db, normalizedEmail);
  return cached ? userFromRows(cached.user, cached.identities) : undefined;
}

export async function resolveViewerUserFromSql(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  email: string,
): Promise<User | undefined> {
  const normalizedEmail = normalizeIdentityEmail(email);
  if (!normalizedEmail) return undefined;
  const existing = await readUserByNormalizedEmail(app, db, normalizedEmail);
  if (existing) return existing;
  const now = new Date();
  const rows = await db
    .insert(juniorUsers)
    .values({
      id: randomUUID(),
      primaryEmail: email.trim(),
      primaryEmailNormalized: normalizedEmail,
      displayName: null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: juniorUsers.primaryEmailNormalized })
    .returning();
  const userRow =
    rows[0] ??
    (
      await db
        .select()
        .from(juniorUsers)
        .where(eq(juniorUsers.primaryEmailNormalized, normalizedEmail))
        .limit(1)
    )[0];
  return userRow ? await readUserById(db, userRow) : undefined;
}

export async function resolveViewerUser(
  app: Pick<BaseContext, "sql" | "state">,
  email: string,
): Promise<User | undefined> {
  return await resolveViewerUserFromSql(app, app.sql.db(), email);
}

export async function findUserByEmailFromSql(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  email: string,
): Promise<User | undefined> {
  const normalizedEmail = normalizeIdentityEmail(email);
  if (!normalizedEmail) return undefined;
  return await readUserByNormalizedEmail(app, db, normalizedEmail);
}

export async function findUserByEmail(
  app: Pick<BaseContext, "sql" | "state">,
  email: string,
): Promise<User | undefined> {
  return await findUserByEmailFromSql(app, app.sql.db(), email);
}

export async function updateViewerDisplayNameFromSql(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  userId: string,
  displayName: string,
): Promise<User | undefined> {
  const rows = await db
    .update(juniorUsers)
    .set({ displayName, updatedAt: new Date() })
    .where(eq(juniorUsers.id, userId))
    .returning();
  await clearCachedUser(app, userId);
  const userRow = rows[0];
  return userRow ? await readUserById(db, userRow) : undefined;
}

export async function readViewerAvatarUrl(
  app: Pick<BaseContext, "sql">,
  userId: string,
): Promise<string | undefined> {
  return (await readUserAvatarUrls(app.sql.db(), [userId])).get(userId);
}

export async function updateViewerDisplayName(
  app: Pick<BaseContext, "sql" | "state">,
  userId: string,
  displayName: string,
): Promise<User | undefined> {
  return await updateViewerDisplayNameFromSql(
    app,
    app.sql.db(),
    userId,
    displayName,
  );
}

export async function setUserAdminFromSql(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  email: string,
  isAdmin: boolean,
): Promise<User | undefined> {
  const user = isAdmin
    ? await resolveViewerUserFromSql(app, db, email)
    : await findUserByEmailFromSql(app, db, email);
  if (!user) return undefined;
  const rows = await db
    .update(juniorUsers)
    .set({ isAdmin, updatedAt: new Date() })
    .where(eq(juniorUsers.id, user.id))
    .returning();
  await clearCachedUser(app, user.id);
  const userRow = rows[0];
  return userRow ? await readUserById(db, userRow) : undefined;
}

export async function listAdminUsersFromSql(
  db: JuniorDatabase,
): Promise<User[]> {
  const rows = await db
    .select()
    .from(juniorUsers)
    .where(eq(juniorUsers.isAdmin, true))
    .orderBy(asc(juniorUsers.primaryEmailNormalized));
  if (rows.length === 0) return [];
  const identityRows = await db
    .select()
    .from(juniorIdentities)
    .where(
      and(
        inArray(
          juniorIdentities.userId,
          rows.map((row) => row.id),
        ),
        eq(juniorIdentities.kind, "user"),
      ),
    )
    .orderBy(
      asc(juniorIdentities.provider),
      asc(juniorIdentities.providerTenantId),
      asc(juniorIdentities.providerSubjectId),
    );
  return rows.map((row) =>
    userFromRows(
      row,
      identityRows.filter((identity) => identity.userId === row.id),
    ),
  );
}

export async function readActorIdentityFromSql(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  actor: Actor,
): Promise<{ identity: Identity; user?: User } | undefined> {
  const identityId = await findActorIdentityId(db, actor);
  return identityId
    ? await readIdentityByIdFromSql(app, db, identityId)
    : undefined;
}

export async function readActorIdentity(
  app: Pick<BaseContext, "sql" | "state">,
  actor: Actor,
): Promise<{ identity: Identity; user?: User } | undefined> {
  return await readActorIdentityFromSql(app, app.sql.db(), actor);
}

export async function readIdentityByIdFromSql(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  identityId: string,
): Promise<{ identity: Identity; user?: User } | undefined> {
  const cached = await readCachedUserByIdentityId(app, db, identityId);
  const cachedIdentity = cached?.identities.find(
    (identity) => identity.id === identityId,
  );
  if (cached && cachedIdentity) {
    return {
      identity: identityFromRow(cachedIdentity),
      user: userFromRows(cached.user, cached.identities),
    };
  }
  const rows = await db
    .select({
      identity: juniorIdentities,
      user: juniorUsers,
    })
    .from(juniorIdentities)
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(
      and(
        eq(juniorIdentities.id, identityId),
        eq(juniorIdentities.kind, "user"),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return undefined;
  return {
    identity: identityFromRow(row.identity),
    ...(row.user ? { user: await readUserById(db, row.user) } : undefined),
  };
}

export async function readIdentityById(
  app: Pick<BaseContext, "sql" | "state">,
  identityId: string,
): Promise<{ identity: Identity; user?: User } | undefined> {
  return await readIdentityByIdFromSql(app, app.sql.db(), identityId);
}

export async function findLinkedIdentityIds(
  app: Pick<BaseContext, "sql">,
  provider: string,
  handles: readonly string[],
): Promise<Map<string, string>> {
  const lower = [...new Set(handles.map((handle) => handle.toLowerCase()))];
  if (lower.length === 0) return new Map();
  const rows = await app.sql
    .db()
    .select({ handle: juniorIdentities.handle, id: juniorIdentities.id })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.provider, provider),
        isNotNull(juniorIdentities.userId),
        inArray(sql`lower(${juniorIdentities.handle})`, lower),
      ),
    );
  const found = new Map<string, string | undefined>();
  for (const row of rows) {
    const handle = row.handle?.toLowerCase();
    if (!handle) continue;
    found.set(handle, found.has(handle) ? undefined : row.id);
  }
  return new Map(
    [...found].flatMap(([handle, id]) => (id ? [[handle, id] as const] : [])),
  );
}

export function createPluginUsers(
  app: Parameters<typeof recognizeAccounts>[0],
  plugin: string,
): PluginUsers {
  return {
    readIdentity: (identityId) => readIdentityById(app, identityId),
    findIdentityIds: async (handles) => {
      const linked = await findLinkedIdentityIds(app, plugin, handles);
      const unknown = [
        ...new Set(handles.map((handle) => handle.toLowerCase())),
      ].filter((handle) => !linked.has(handle));
      if (unknown.length === 0) return linked;
      await recognizeAccounts(app, plugin, unknown);
      return await findLinkedIdentityIds(app, plugin, handles);
    },
  };
}
