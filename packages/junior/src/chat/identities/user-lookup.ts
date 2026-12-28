import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type {
  PluginEgress,
  PluginLinkedHandleLookup,
} from "@sentry/junior-plugin-api";
import { searchPluginUsers } from "@/chat/identities/plugin-user-search";
import { normalizeIdentityEmail } from "@/chat/identity-email";
import { readCachedLinkedHandle } from "@/chat/identities/user-cache";
import { SlackActionError } from "@/chat/slack-format/action-error";
import { slackMention } from "@/chat/slack-format/mention";
import { parseSlackUserId, type SlackTeamId } from "@/chat/slack-format/ids";
import type {
  SlackUserProfile,
  SlackWorkspaceContext,
} from "@/chat/slack-workspace";
import { juniorIdentities } from "@/db/schema";

const linkedSlackIdentity = alias(
  juniorIdentities,
  "user_lookup_slack_identity",
);

type LinkedIdentity = { provider: string; handle: string };
type UserLookupProfile =
  | SlackUserProfile
  | Pick<SlackUserProfile, "id" | "name">;
type UserLookupMatch = UserLookupProfile & {
  provider: "slack";
  has_user: boolean;
  mention: string;
  matched_providers: string[];
  linked_identities?: LinkedIdentity[];
};

type UserLookupSearchMeta = {
  searched_pages: number;
  searched_user_count: number;
  truncated: boolean;
};

export type UserLookupResult = {
  provider?: string;
  query: string;
  count: number;
  ambiguous: boolean;
  mention?: string;
  user?: UserLookupMatch | undefined;
  users?: UserLookupMatch[];
  accounts?: UnlinkedAccount[];
} & Partial<UserLookupSearchMeta>;

type UnlinkedAccount = {
  provider: string;
  has_user: false;
  id: string;
  handle?: string | undefined;
  display_name?: string | undefined;
  url?: string | undefined;
};

type ProviderMatches = {
  provider: string;
  users: UserLookupProfile[];
  search?: UserLookupSearchMeta | undefined;
};

const MAX_LOOKUP_USERS = 10;

export function isSlackUserNotFound(error: unknown): boolean {
  return (
    error instanceof SlackActionError &&
    (error.apiError === "user_not_found" || error.code === "not_found")
  );
}

function slackProfileFromIdentity(
  identity: typeof juniorIdentities.$inferSelect,
): SlackUserProfile {
  return {
    id: identity.providerSubjectId,
    name: identity.handle ?? undefined,
    real_name: identity.displayName ?? undefined,
    display_name: identity.displayName ?? undefined,
    email: identity.email ?? undefined,
    is_bot: false,
    is_deleted: false,
  };
}

function slackMentionProfileFromIdentity(
  identity: typeof juniorIdentities.$inferSelect,
): UserLookupProfile {
  return {
    id: identity.providerSubjectId,
    name: identity.handle ?? undefined,
  };
}

async function storedSlackUserByEmail(
  app: Pick<BaseContext, "sql">,
  teamId: SlackTeamId,
  email: string,
): Promise<SlackUserProfile | undefined> {
  const emailNormalized = normalizeIdentityEmail(email);
  if (!emailNormalized) return undefined;
  const identities = await app.sql
    .db()
    .select()
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, "slack"),
        eq(juniorIdentities.providerTenantId, teamId),
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.emailVerified, true),
        eq(juniorIdentities.emailNormalized, emailNormalized),
      ),
    )
    .limit(2);
  if (identities.length > 1) {
    throw new Error(
      `Multiple Slack users share verified email ${emailNormalized} in workspace ${teamId}`,
    );
  }
  return identities[0] ? slackProfileFromIdentity(identities[0]) : undefined;
}

async function linkedIdentitiesBySlackUser(
  app: Pick<BaseContext, "config" | "sql">,
  teamId: SlackTeamId,
  slackUserIds: string[],
  providers: string[],
): Promise<Map<string, LinkedIdentity[]>> {
  const linked = new Map<string, LinkedIdentity[]>();
  const otherProviders = providers.filter((provider) => provider !== "slack");
  if (slackUserIds.length === 0 || otherProviders.length === 0) return linked;
  const rows = await app.sql
    .db()
    .select({
      slackUserId: linkedSlackIdentity.providerSubjectId,
      provider: juniorIdentities.provider,
      handle: juniorIdentities.handle,
    })
    .from(linkedSlackIdentity)
    .innerJoin(
      juniorIdentities,
      and(
        eq(juniorIdentities.userId, linkedSlackIdentity.userId),
        eq(juniorIdentities.kind, "user"),
        inArray(juniorIdentities.provider, otherProviders),
        isNotNull(juniorIdentities.handle),
      ),
    )
    .where(
      and(
        eq(linkedSlackIdentity.kind, "user"),
        eq(linkedSlackIdentity.provider, "slack"),
        eq(linkedSlackIdentity.providerTenantId, teamId),
        inArray(linkedSlackIdentity.providerSubjectId, slackUserIds),
      ),
    )
    .orderBy(juniorIdentities.provider, juniorIdentities.handle);
  for (const row of rows) {
    if (!row.handle) continue;
    const entries = linked.get(row.slackUserId) ?? [];
    entries.push({ provider: row.provider, handle: row.handle });
    linked.set(row.slackUserId, entries);
  }
  return linked;
}

async function slackUserIdsWithUser(
  app: Pick<BaseContext, "config" | "sql">,
  teamId: SlackTeamId,
  slackUserIds: string[],
): Promise<Set<string>> {
  if (slackUserIds.length === 0) return new Set();
  const rows = await app.sql
    .db()
    .select({ slackUserId: juniorIdentities.providerSubjectId })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.provider, "slack"),
        eq(juniorIdentities.providerTenantId, teamId),
        inArray(juniorIdentities.providerSubjectId, slackUserIds),
        isNotNull(juniorIdentities.userId),
      ),
    );
  return new Set(rows.map((row) => row.slackUserId));
}

export function looksLikeEmail(query: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(query);
}

function slackUserIdFromQuery(query: string) {
  return (
    parseSlackUserId(query) ??
    parseSlackUserId(/^<@([UW][A-Z0-9]+)(?:\|[^<>]*)?>$/.exec(query)?.[1])
  );
}

async function findSlackUsers(
  app: Pick<BaseContext, "config" | "sql"> & SlackWorkspaceContext,
  teamId: SlackTeamId,
  query: string,
): Promise<ProviderMatches> {
  const userId = slackUserIdFromQuery(query);
  if (userId) {
    return {
      provider: "slack",
      users: [await app.slackWorkspace.readUser(userId)],
    };
  }

  if (looksLikeEmail(query)) {
    const profile =
      (await storedSlackUserByEmail(app, teamId, query)) ??
      (await app.slackWorkspace.findUserByEmail(query));
    return { provider: "slack", users: profile ? [profile] : [] };
  }

  const result = await app.slackWorkspace.searchUsers({
    query,
    limit: MAX_LOOKUP_USERS,
    maxPages: 3,
  });
  return {
    provider: "slack",
    users: result.users,
    search: {
      searched_pages: result.searched_pages,
      searched_user_count: result.searched_user_count,
      truncated: result.truncated,
    },
  };
}

async function findStoredUsers(
  app: Pick<BaseContext, "config" | "sql">,
  teamId: SlackTeamId,
  providers: string[],
  query: string,
): Promise<ProviderMatches[]> {
  if (providers.length === 0) return [];
  const emailNormalized = looksLikeEmail(query)
    ? normalizeIdentityEmail(query)
    : undefined;
  const rows = await app.sql
    .db()
    .select({ provider: juniorIdentities.provider, slack: linkedSlackIdentity })
    .from(juniorIdentities)
    .innerJoin(
      linkedSlackIdentity,
      and(
        eq(linkedSlackIdentity.userId, juniorIdentities.userId),
        eq(linkedSlackIdentity.kind, "user"),
        eq(linkedSlackIdentity.provider, "slack"),
        eq(linkedSlackIdentity.providerTenantId, teamId),
      ),
    )
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        inArray(juniorIdentities.provider, providers),
        or(
          eq(juniorIdentities.providerSubjectId, query),
          sql`lower(${juniorIdentities.handle}) = lower(${query})`,
          emailNormalized
            ? and(
                eq(juniorIdentities.emailVerified, true),
                eq(juniorIdentities.emailNormalized, emailNormalized),
              )
            : undefined,
        ),
      ),
    )
    .orderBy(juniorIdentities.provider)
    .limit(MAX_LOOKUP_USERS * providers.length);
  return providers.map((provider) => ({
    provider,
    users: rows
      .filter((row) => row.provider === provider)
      .slice(0, MAX_LOOKUP_USERS)
      .map((row) => slackMentionProfileFromIdentity(row.slack)),
  }));
}

async function findPluginUsers(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    SlackWorkspaceContext &
    Pick<PluginsContext, "plugins">,
  teamId: SlackTeamId,
  egress: PluginEgress,
  providers: string[],
  query: string,
): Promise<{ matches: ProviderMatches[]; accounts: UnlinkedAccount[] }> {
  const results = (
    await searchPluginUsers(app, { egress, providers, query })
  ).filter((result) => result.accounts.length > 0);
  if (results.length === 0) return { matches: [], accounts: [] };
  const rows = await app.sql
    .db()
    .select({
      provider: juniorIdentities.provider,
      subjectId: juniorIdentities.providerSubjectId,
      slack: linkedSlackIdentity,
    })
    .from(juniorIdentities)
    .innerJoin(
      linkedSlackIdentity,
      and(
        eq(linkedSlackIdentity.userId, juniorIdentities.userId),
        eq(linkedSlackIdentity.kind, "user"),
        eq(linkedSlackIdentity.provider, "slack"),
        eq(linkedSlackIdentity.providerTenantId, teamId),
      ),
    )
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        or(
          ...results.map((result) =>
            and(
              eq(juniorIdentities.provider, result.provider),
              inArray(
                juniorIdentities.providerSubjectId,
                result.accounts.map((account) => account.id),
              ),
            ),
          ),
        ),
      ),
    );
  const slackBySubject = new Map(
    rows.map((row) => [`${row.provider}:${row.subjectId}`, row.slack]),
  );
  return {
    matches: results.map((result) => ({
      provider: result.provider,
      users: result.accounts.flatMap((account) => {
        const slack = slackBySubject.get(`${result.provider}:${account.id}`);
        return slack ? [slackMentionProfileFromIdentity(slack)] : [];
      }),
    })),
    accounts: results.flatMap((result) =>
      result.accounts
        .filter(
          (account) => !slackBySubject.has(`${result.provider}:${account.id}`),
        )
        .map((account) => ({
          provider: result.provider,
          has_user: false as const,
          id: account.id,
          handle: account.handle,
          display_name: account.displayName,
          url: account.url,
        })),
    ),
  };
}

async function lookupResult(
  app: Pick<BaseContext, "config" | "sql">,
  args: {
    teamId: SlackTeamId;
    providers: string[];
    provider?: string | undefined;
    query: string;
    matches: ProviderMatches[];
    accounts: UnlinkedAccount[];
  },
): Promise<UserLookupResult> {
  const byUserId = new Map<string, UserLookupMatch>();
  const exactUserIds = new Set<string>();
  for (const { provider, search, users } of args.matches) {
    for (const user of users) {
      if (!search) exactUserIds.add(user.id);
      const existing = byUserId.get(user.id);
      if (existing) {
        if (!existing.matched_providers.includes(provider)) {
          existing.matched_providers.push(provider);
        }
        continue;
      }
      byUserId.set(user.id, {
        ...user,
        provider: "slack",
        has_user: false,
        mention: slackMention(user.id),
        matched_providers: [provider],
      });
    }
  }
  const candidates = [...byUserId.values()]
    .sort(
      (left, right) =>
        Number(exactUserIds.has(right.id)) - Number(exactUserIds.has(left.id)),
    )
    .slice(0, MAX_LOOKUP_USERS);
  const candidateIds = candidates.map((user) => user.id);
  const [linked, withUser] = await Promise.all([
    linkedIdentitiesBySlackUser(app, args.teamId, candidateIds, args.providers),
    slackUserIdsWithUser(app, args.teamId, candidateIds),
  ]);
  const users = candidates.map((user) => {
    const match: UserLookupMatch = { ...user, has_user: withUser.has(user.id) };
    const linkedIdentities = linked.get(user.id);
    if (linkedIdentities) match.linked_identities = linkedIdentities;
    return match;
  });
  const search = args.matches.find((match) => match.search)?.search;
  return {
    ...(args.provider ? { provider: args.provider } : undefined),
    query: args.query,
    count: users.length,
    ambiguous: users.length + args.accounts.length > 1,
    ...(users.length === 1
      ? { mention: users[0]!.mention, user: users[0] }
      : { users }),
    ...(args.accounts.length > 0 ? { accounts: args.accounts } : undefined),
    ...search,
  };
}

async function findMatches(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    SlackWorkspaceContext &
    Pick<PluginsContext, "plugins">,
  teamId: SlackTeamId,
  egress: PluginEgress,
  providers: string[],
  provider: string | undefined,
  query: string,
): Promise<{ matches: ProviderMatches[]; accounts: UnlinkedAccount[] }> {
  if (provider === "slack") {
    return {
      matches: [await findSlackUsers(app, teamId, query)],
      accounts: [],
    };
  }
  const otherProviders = provider
    ? [provider]
    : providers.filter((name) => name !== "slack");
  const [slack, stored, plugin] = await Promise.all([
    !provider && providers.includes("slack")
      ? findSlackUsers(app, teamId, query).catch((error: unknown) => {
          if (isSlackUserNotFound(error)) {
            return { provider: "slack", users: [] };
          }
          throw error;
        })
      : undefined,
    findStoredUsers(app, teamId, otherProviders, query),
    findPluginUsers(app, teamId, egress, otherProviders, query),
  ]);
  return {
    matches: [...(slack ? [slack] : []), ...stored, ...plugin.matches],
    accounts: plugin.accounts,
  };
}

export async function lookupUsers(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    SlackWorkspaceContext &
    Pick<PluginsContext, "plugins">,
  input: {
    egress: PluginEgress;
    provider?: string | undefined;
    providers: [string, ...string[]];
    query: string;
    teamId: SlackTeamId;
  },
): Promise<UserLookupResult> {
  const { egress, provider, providers, query, teamId } = input;
  return await lookupResult(app, {
    teamId,
    providers,
    provider,
    query,
    ...(await findMatches(app, teamId, egress, providers, provider, query)),
  });
}

export async function findLinkedHandle(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    SlackWorkspaceContext &
    Pick<PluginsContext, "plugins">,
  input: {
    egress: PluginEgress;
    provider: string;
    providers: [string, ...string[]];
    query: string;
    teamId: SlackTeamId;
  },
): Promise<PluginLinkedHandleLookup> {
  const { provider, ...lookup } = input;
  return await readCachedLinkedHandle(
    app,
    input,
    async () => await loadLinkedHandle(app, provider, lookup),
  );
}

async function loadLinkedHandle(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    SlackWorkspaceContext &
    Pick<PluginsContext, "plugins">,
  provider: string,
  lookup: Parameters<typeof lookupUsers>[1],
): Promise<PluginLinkedHandleLookup> {
  let result: UserLookupResult;
  try {
    result = await lookupUsers(app, lookup);
  } catch (error) {
    if (isSlackUserNotFound(error)) return { status: "not_found" };
    throw error;
  }
  const users = result.user ? [result.user] : (result.users ?? []);
  if (users.length === 0) return { status: "not_found" };
  if (users.length > 1) return { status: "ambiguous" };
  const handle = users[0]!.linked_identities?.find(
    (identity) => identity.provider === provider,
  )?.handle;
  return handle ? { status: "found", handle } : { status: "unlinked" };
}
