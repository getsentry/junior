import type { StateAdapter } from "chat";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorIdentities, juniorUsers } from "@/db/schema";
import { recordStartedConversationParticipants } from "@/chat/conversations/sql/participants";
import {
  clearCachedIdentityUser,
  clearCachedLinkedHandles,
  clearCachedUser,
} from "./user-cache";
import {
  GOOGLE_IDENTITY_PROVIDER,
  normalizeIdentityEmail,
  type IdentityUpsert,
  type StoredIdentity,
} from "./identity";

type IdentityRow = typeof juniorIdentities.$inferSelect;

function dateFromMs(ms: number): Date {
  return new Date(ms);
}

function tenantId(value: string | undefined): string {
  return value ?? "";
}

type UserByEmail = { id: string; displayName: string | null } | undefined;

async function readUserByEmail(
  executor: JuniorSqlDatabase,
  emailNormalized: string,
): Promise<UserByEmail> {
  const [user] = await executor
    .db()
    .select({ id: juniorUsers.id, displayName: juniorUsers.displayName })
    .from(juniorUsers)
    .where(eq(juniorUsers.primaryEmailNormalized, emailNormalized));
  return user;
}

async function upsertUser(
  executor: JuniorSqlDatabase,
  args: {
    displayName?: string | undefined;
    email: string;
    emailNormalized: string;
    nowMs: number;
  },
  existing: UserByEmail,
): Promise<string> {
  // The upsert locks the User row until the caller's transaction commits. A
  // long transaction, such as a fork copy, would then block every other write
  // for this User, such as GitHub webhooks. Skip it when it changes nothing.
  if (existing && (existing.displayName !== null || !args.displayName)) {
    return existing.id;
  }
  const rows = await executor
    .db()
    .insert(juniorUsers)
    .values({
      id: randomUUID(),
      primaryEmail: args.email,
      primaryEmailNormalized: args.emailNormalized,
      displayName: args.displayName ?? null,
      createdAt: dateFromMs(args.nowMs),
      updatedAt: dateFromMs(args.nowMs),
    })
    .onConflictDoUpdate({
      target: juniorUsers.primaryEmailNormalized,
      set: {
        displayName: sql`coalesce(${juniorUsers.displayName}, excluded.display_name)`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
    .returning({ id: juniorUsers.id });
  const id = rows[0]?.id;
  if (!id) {
    throw new Error("User identity upsert returned no row");
  }
  return id;
}

async function existingIdentity(
  executor: JuniorSqlDatabase,
  identity: IdentityUpsert,
): Promise<IdentityRow | undefined> {
  const rows = await executor
    .db()
    .select()
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, identity.provider),
        eq(
          juniorIdentities.providerTenantId,
          tenantId(identity.providerTenantId),
        ),
        eq(juniorIdentities.providerSubjectId, identity.providerSubjectId),
      ),
    );
  return rows[0];
}

async function upsertIdentityRecord(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  identity: IdentityUpsert,
  linkedUserId: string | undefined,
  nowMs: number,
): Promise<StoredIdentity> {
  const emailNormalized = normalizeIdentityEmail(identity.email);
  const email = emailNormalized
    ? identity.email?.trim() || emailNormalized
    : undefined;
  // The User of a verified email is most often the one to link, so read it
  // beside the Identity. The Identity's own verified email wins below.
  const guessedEmail =
    identity.kind === "user" && identity.emailVerified
      ? emailNormalized
      : undefined;
  const [existing, guessedUser] = await Promise.all([
    existingIdentity(executor, identity),
    guessedEmail ? readUserByEmail(executor, guessedEmail) : undefined,
  ]);
  const userEmailNormalized =
    existing?.emailVerified && existing.emailNormalized
      ? existing.emailNormalized
      : identity.emailVerified
        ? emailNormalized
        : undefined;
  const userEmail =
    existing?.emailVerified && existing.email
      ? existing.email
      : (email ?? userEmailNormalized);
  const verifiedUserId =
    identity.kind === "user" && userEmailNormalized
      ? await upsertUser(
          executor,
          {
            email: userEmail ?? userEmailNormalized,
            emailNormalized: userEmailNormalized,
            nowMs,
            ...(existing?.displayName || identity.displayName
              ? { displayName: existing?.displayName ?? identity.displayName }
              : undefined),
          },
          userEmailNormalized === guessedEmail
            ? guessedUser
            : await readUserByEmail(executor, userEmailNormalized),
        )
      : undefined;
  if (
    existing?.userId &&
    verifiedUserId &&
    existing.userId !== verifiedUserId
  ) {
    throw new Error("Identity verified email conflicts with linked user");
  }
  if (linkedUserId && verifiedUserId && linkedUserId !== verifiedUserId) {
    throw new Error("Linked identity conflicts with verified email user");
  }
  if (existing?.userId && linkedUserId && existing.userId !== linkedUserId) {
    throw new Error("Identity conflicts with linked user");
  }
  const userId = existing?.userId ?? linkedUserId ?? verifiedUserId;
  const rows = await executor
    .db()
    .insert(juniorIdentities)
    .values({
      id: randomUUID(),
      userId: userId ?? null,
      kind: identity.kind,
      provider: identity.provider,
      providerTenantId: tenantId(identity.providerTenantId),
      providerSubjectId: identity.providerSubjectId,
      displayName: identity.displayName ?? null,
      handle: identity.handle ?? null,
      email: email ?? null,
      emailNormalized: emailNormalized ?? null,
      emailVerified: Boolean(identity.emailVerified && emailNormalized),
      avatarUrl: identity.avatarUrl ?? null,
      metadata: identity.metadata ?? null,
      createdAt: dateFromMs(nowMs),
      updatedAt: dateFromMs(nowMs),
    })
    .onConflictDoUpdate({
      target: [
        juniorIdentities.provider,
        juniorIdentities.providerTenantId,
        juniorIdentities.providerSubjectId,
      ],
      set: {
        kind: sql`excluded.kind`,
        userId: sql`coalesce(${juniorIdentities.userId}, excluded.user_id)`,
        displayName: linkedUserId
          ? sql`coalesce(excluded.display_name, ${juniorIdentities.displayName})`
          : sql`coalesce(${juniorIdentities.displayName}, excluded.display_name)`,
        handle: linkedUserId
          ? sql`coalesce(excluded.handle, ${juniorIdentities.handle})`
          : sql`coalesce(${juniorIdentities.handle}, excluded.handle)`,
        email: sql`case when ${juniorIdentities.emailVerified} then coalesce(${juniorIdentities.email}, excluded.email) when excluded.email_verified then excluded.email else coalesce(${juniorIdentities.email}, excluded.email) end`,
        emailNormalized: sql`case when ${juniorIdentities.emailVerified} then coalesce(${juniorIdentities.emailNormalized}, excluded.email_normalized) when excluded.email_verified then excluded.email_normalized else coalesce(${juniorIdentities.emailNormalized}, excluded.email_normalized) end`,
        emailVerified: sql`${juniorIdentities.emailVerified} OR excluded.email_verified`,
        // The provider's latest photo wins. Without one, keep the saved photo.
        avatarUrl:
          identity.avatarUrl === undefined
            ? sql`${juniorIdentities.avatarUrl}`
            : sql`excluded.avatar_url`,
        metadata: sql`coalesce(${juniorIdentities.metadata}, excluded.metadata_json)`,
        updatedAt: sql`excluded.updated_at`,
      },
      ...(linkedUserId
        ? {
            setWhere: sql`${juniorIdentities.userId} IS NULL OR ${juniorIdentities.userId} = excluded.user_id`,
          }
        : undefined),
    })
    .returning({
      emailNormalized: juniorIdentities.emailNormalized,
      handle: juniorIdentities.handle,
      id: juniorIdentities.id,
      userId: juniorIdentities.userId,
    });
  const row = rows[0];
  if (!row) {
    if (linkedUserId) {
      throw new Error("Identity conflicts with linked user");
    }
    throw new Error("Identity upsert returned no row");
  }
  const previousUserId = existing?.userId;
  // Person lookups match these columns. Most writes, such as the actor of
  // each message, change none of them, so they keep the linked handles.
  const lookupChanged =
    !existing ||
    existing.userId !== row.userId ||
    existing.handle !== row.handle ||
    existing.emailNormalized !== row.emailNormalized;
  await Promise.all([
    row.userId ? clearCachedUser(app, row.userId) : undefined,
    previousUserId && previousUserId !== row.userId
      ? clearCachedUser(app, previousUserId)
      : undefined,
    lookupChanged ? clearCachedLinkedHandles(app) : undefined,
  ]);
  // Check every write that may have set the User, not only a known existing
  // row: a concurrent first write can create the Identity and its roots
  // between the read above and this upsert.
  if (!existing?.userId && row.userId && identity.kind === "user") {
    await Promise.all([
      clearCachedIdentityUser(app, row.id),
      recordStartedConversationParticipants(executor, {
        identityId: row.id,
        userId: row.userId,
      }),
    ]);
  }
  return {
    id: row.id,
    ...(row.userId ? { userId: row.userId } : undefined),
  };
}

/** Read the saved timezone for one user. */
export async function readUserTimezone(
  db: JuniorDatabase,
  userId: string,
): Promise<string | undefined> {
  const rows = await db
    .select({ timezone: juniorUsers.timezone })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, userId))
    .limit(1);
  return rows[0]?.timezone ?? undefined;
}

/** Save the IANA timezone for one user. */
export async function saveUserTimezone(
  db: JuniorDatabase,
  userId: string,
  timezone: string,
  nowMs: number,
): Promise<void> {
  await db
    .update(juniorUsers)
    .set({ timezone, updatedAt: dateFromMs(nowMs) })
    .where(
      and(
        eq(juniorUsers.id, userId),
        sql`${juniorUsers.timezone} is distinct from ${timezone}`,
      ),
    );
}

/** Return the Slack user most recently linked to a Junior user. */
export async function linkedSlackUser(
  db: JuniorDatabase,
  userId: string,
): Promise<{ teamId: string; userId: string } | undefined> {
  const rows = await db
    .select({
      teamId: juniorIdentities.providerTenantId,
      slackUserId: juniorIdentities.providerSubjectId,
    })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.userId, userId),
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.provider, "slack"),
      ),
    )
    .orderBy(desc(juniorIdentities.updatedAt))
    .limit(1);
  const row = rows[0];
  return row?.teamId
    ? { teamId: row.teamId, userId: row.slackUserId }
    : undefined;
}

/** Persist one provider identity observation and link verified emails to users. */
export async function upsertIdentity(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  identity: IdentityUpsert,
  nowMs: number = Date.now(),
): Promise<StoredIdentity> {
  return await upsertIdentityRecord(app, executor, identity, undefined, nowMs);
}

/**
 * Persist one provider identity after a trusted account-linking flow.
 * Callers must use provider-verified account data, such as GitHub's authenticated
 * user response, never identity claims inferred from content such as Git commits.
 */
export async function upsertLinkedIdentity(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  userId: string,
  identity: IdentityUpsert,
  nowMs: number = Date.now(),
): Promise<StoredIdentity> {
  return await upsertIdentityRecord(app, executor, identity, userId, nowMs);
}

/**
 * Find the one user whose primary email is in a provider-verified email list.
 * Return undefined when no user or more than one user matches.
 */
export async function findUserByVerifiedEmails(
  executor: JuniorSqlDatabase,
  emails: readonly string[],
): Promise<{ email: string; userId: string } | undefined> {
  const normalized = new Set(
    emails.map((email) => normalizeIdentityEmail(email) ?? ""),
  );
  normalized.delete("");
  if (normalized.size === 0) return undefined;
  const rows = await executor
    .db()
    .select({
      email: juniorUsers.primaryEmail,
      userId: juniorUsers.id,
    })
    .from(juniorUsers)
    .where(inArray(juniorUsers.primaryEmailNormalized, Array.from(normalized)))
    .limit(2);
  return rows.length === 1 ? rows[0] : undefined;
}

const linkedSlackIdentity = alias(juniorIdentities, "linked_slack_identity");

/** One Slack user in the bot workspace and the User behind it. */
export interface LinkedSlackUser {
  slackUserId: string;
  user: { displayName?: string; email: string; id: string };
}

const linkedSlackUserColumns = {
  displayName: juniorUsers.displayName,
  email: juniorUsers.primaryEmail,
  slackUserId: linkedSlackIdentity.providerSubjectId,
  userId: juniorUsers.id,
};

function singleLinkedSlackUser(
  rows: {
    displayName: string | null;
    email: string;
    slackUserId: string;
    userId: string;
  }[],
): LinkedSlackUser | undefined {
  const [row] = rows;
  if (rows.length !== 1 || !row) return undefined;
  return {
    slackUserId: row.slackUserId,
    user: {
      id: row.userId,
      email: row.email,
      ...(row.displayName ? { displayName: row.displayName } : undefined),
    },
  };
}

/**
 * Find the one Slack user in a workspace who is linked to an exact provider
 * Identity, and the User behind both.
 *
 * Only the provider account id from an account-linking flow matches. Handles,
 * emails, and display names never match. Return undefined when no Slack user
 * or more than one Slack user matches.
 */
export async function findLinkedSlackUser(
  executor: JuniorSqlDatabase,
  args: { provider: string; providerSubjectId: string; slackTeamId: string },
): Promise<LinkedSlackUser | undefined> {
  const rows = await executor
    .db()
    .select(linkedSlackUserColumns)
    .from(juniorIdentities)
    // The join needs a user on both sides, so unlinked identities drop out.
    .innerJoin(
      linkedSlackIdentity,
      and(
        eq(linkedSlackIdentity.userId, juniorIdentities.userId),
        eq(linkedSlackIdentity.kind, "user"),
        eq(linkedSlackIdentity.provider, "slack"),
        eq(linkedSlackIdentity.providerTenantId, args.slackTeamId),
      ),
    )
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.provider, args.provider),
        eq(juniorIdentities.providerTenantId, ""),
        eq(juniorIdentities.providerSubjectId, args.providerSubjectId),
      ),
    )
    .limit(2);
  return singleLinkedSlackUser(rows);
}

/**
 * Find the one Slack user in a workspace whose User has this primary email.
 *
 * The caller must have verified that the person sent from this address.
 * Return undefined when no Slack user or more than one Slack user matches.
 */
export async function findSlackUserByPrimaryEmail(
  executor: JuniorSqlDatabase,
  args: { normalizedEmail: string; slackTeamId: string },
): Promise<LinkedSlackUser | undefined> {
  const rows = await executor
    .db()
    .select(linkedSlackUserColumns)
    .from(juniorUsers)
    .innerJoin(
      linkedSlackIdentity,
      eq(linkedSlackIdentity.userId, juniorUsers.id),
    )
    .where(
      and(
        eq(juniorUsers.primaryEmailNormalized, args.normalizedEmail),
        eq(linkedSlackIdentity.kind, "user"),
        eq(linkedSlackIdentity.provider, "slack"),
        eq(linkedSlackIdentity.providerTenantId, args.slackTeamId),
      ),
    )
    .limit(2);
  return singleLinkedSlackUser(rows);
}

/** Remove one exact provider identity owned by a workspace Slack user. */
export async function deleteProviderIdentityForSlackUser(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  slackTeamId: string,
  slackUserId: string,
  provider: string,
  providerSubjectId: string,
): Promise<void> {
  const slackRows = await executor
    .db()
    .select({ userId: juniorIdentities.userId })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.provider, "slack"),
        eq(juniorIdentities.providerTenantId, slackTeamId),
        eq(juniorIdentities.providerSubjectId, slackUserId),
      ),
    )
    .limit(1);
  const userId = slackRows[0]?.userId;
  if (!userId) return;
  await deleteProviderIdentityForUser(
    app,
    executor,
    userId,
    provider,
    providerSubjectId,
  );
}

/** Remove one exact provider identity owned by a user. */
export async function deleteProviderIdentityForUser(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  userId: string,
  provider: string,
  providerSubjectId: string,
): Promise<void> {
  await executor
    .db()
    .delete(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.userId, userId),
        eq(juniorIdentities.provider, provider),
        eq(juniorIdentities.providerTenantId, ""),
        eq(juniorIdentities.providerSubjectId, providerSubjectId),
      ),
    );
  await Promise.all([
    clearCachedUser(app, userId),
    clearCachedLinkedHandles(app),
  ]);
}

/**
 * Save one Google sign-in. Link the Google identity to the user of its
 * verified email, and set its sign-in time. Return the previous sign-in
 * time, if any.
 */
export async function recordGoogleSignIn(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  account: {
    avatarUrl?: string | undefined;
    displayName?: string | undefined;
    email: string;
    subject: string;
  },
  nowMs: number = Date.now(),
): Promise<number | undefined> {
  const stored = await upsertIdentity(
    app,
    executor,
    {
      kind: "user",
      provider: GOOGLE_IDENTITY_PROVIDER,
      providerSubjectId: account.subject,
      email: account.email,
      emailVerified: true,
      displayName: account.displayName,
      // Each sign-in has the current photo, so a missing photo clears it.
      avatarUrl: account.avatarUrl ?? null,
    },
    nowMs,
  );
  const [previous] = await executor
    .db()
    .select({ signedInAt: juniorIdentities.signedInAt })
    .from(juniorIdentities)
    .where(eq(juniorIdentities.id, stored.id))
    .limit(1);
  await executor
    .db()
    .update(juniorIdentities)
    .set({ signedInAt: dateFromMs(nowMs) })
    .where(eq(juniorIdentities.id, stored.id));
  return previous?.signedInAt?.getTime();
}
