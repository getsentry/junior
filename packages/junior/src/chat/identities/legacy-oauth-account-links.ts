/**
 * One-time heartbeat migration: link the account of each OAuth token saved
 * before the callback linked accounts (#1359, #2201). The token names the
 * account and its key names the person, so it needs no provider call.
 * TODO(dcramer): Delete after it completes on every deployment.
 */
import type { AppContext } from "@/app/context-types";
import { and, asc, eq, gt, inArray, isNotNull } from "drizzle-orm";
import { juniorIdentities, juniorUsers } from "@/db/schema";
import { legacyWebActorUserId } from "@/chat/conversations/legacy-web-actor-id";
import { StateAdapterTokenStore } from "@/chat/credentials/state-adapter-token-store";
import { mapBounded } from "@/chat/fan-out";
import { withSpan } from "@/chat/logging";
import { getOAuthAccountProviders } from "@/chat/plugins/credential-hooks";
import { isNativeIdentityProvider } from "./identity";
import { upsertLinkedIdentity } from "./sql";

const KEY_PREFIX = "junior:identities:legacy_oauth_account_links";
const DONE_KEY = `${KEY_PREFIX}:done`;
const CLAIM_KEY = `${KEY_PREFIX}:claim`;
const CURSOR_KEY = `${KEY_PREFIX}:cursor`;
const BUDGET_MS = 10_000;
// Longer than the budget plus one page, so a live run keeps it.
const CLAIM_TTL_MS = 60_000;
const CURSOR_TTL_MS = 24 * 60 * 60 * 1_000;
const DONE_TTL_MS = 365 * 24 * 60 * 60 * 1_000;
const PAGE_SIZE = 100;

type UserPageRow = { email: string; id: string; slackUserIds: string[] };

async function listUserPage(
  app: Pick<AppContext, "sql">,
  afterUserId: string,
): Promise<UserPageRow[]> {
  const db = app.sql.db();
  const users = await db
    .select({ email: juniorUsers.primaryEmail, id: juniorUsers.id })
    .from(juniorUsers)
    .where(gt(juniorUsers.id, afterUserId))
    .orderBy(asc(juniorUsers.id))
    .limit(PAGE_SIZE);
  if (users.length === 0) return [];
  const slackIdentities = await db
    .select({
      slackUserId: juniorIdentities.providerSubjectId,
      userId: juniorIdentities.userId,
    })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.provider, "slack"),
        inArray(
          juniorIdentities.userId,
          users.map((user) => user.id),
        ),
      ),
    );
  return users.map((user) => ({
    ...user,
    slackUserIds: slackIdentities
      .filter((identity) => identity.userId === user.id)
      .map((identity) => identity.slackUserId),
  }));
}

/** Return `userId:provider` for each provider account already linked. */
async function listLinkedProviders(
  app: Pick<AppContext, "sql">,
  userIds: string[],
  providers: string[],
): Promise<Set<string>> {
  const rows = await app.sql
    .db()
    .select({
      provider: juniorIdentities.provider,
      userId: juniorIdentities.userId,
    })
    .from(juniorIdentities)
    .where(
      and(
        inArray(juniorIdentities.userId, userIds),
        inArray(juniorIdentities.provider, providers),
      ),
    );
  return new Set(rows.map((row) => `${row.userId}:${row.provider}`));
}

/** True when a person already holds this provider account. */
async function isAccountLinked(
  app: Pick<AppContext, "sql">,
  provider: string,
  accountId: string,
): Promise<boolean> {
  const rows = await app.sql
    .db()
    .select({ id: juniorIdentities.id })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, provider),
        eq(juniorIdentities.providerTenantId, ""),
        eq(juniorIdentities.providerSubjectId, accountId),
        isNotNull(juniorIdentities.userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Link the stored account of each provider the User has no identity for. */
async function linkUserAccounts(
  app: Pick<AppContext, "config" | "sql" | "state">,
  tokenStore: StateAdapterTokenStore,
  user: UserPageRow,
  providers: string[],
): Promise<number> {
  const tokenKeys = [
    ...user.slackUserIds,
    user.id,
    legacyWebActorUserId(user.email),
  ];
  let linked = 0;
  /* oxlint-disable no-await-in-loop -- The first key with an account wins, and a User has few keys. */
  for (const provider of providers) {
    for (const key of tokenKeys) {
      const account = (await tokenStore.get(key, provider))?.account;
      if (!account) continue;
      if (!(await isAccountLinked(app, provider, account.id))) {
        await upsertLinkedIdentity(app, app.sql, user.id, {
          kind: "user",
          provider,
          providerSubjectId: account.id,
          displayName: account.displayName,
          handle: account.handle ?? account.label,
        });
        linked += 1;
      }
      break;
    }
  }
  /* oxlint-enable no-await-in-loop */
  return linked;
}

/** Link OAuth accounts that connections saved before linking existed. */
export async function runLegacyOAuthAccountLinkBackfill(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
): Promise<void> {
  const { state } = app;
  if (await state.get(DONE_KEY)) return;
  const providers = getOAuthAccountProviders(app).filter(
    (provider) => !isNativeIdentityProvider(provider),
  );
  if (providers.length === 0) return;
  if (!(await state.setIfNotExists(CLAIM_KEY, "running", CLAIM_TTL_MS))) {
    return;
  }
  const tokenStore = new StateAdapterTokenStore(app, state);
  const deadlineMs = Date.now() + BUDGET_MS;
  try {
    await withSpan(
      "identities.legacy_oauth_account_links",
      "identities.legacy_oauth_account_links",
      {},
      async (setSpanAttributes) => {
        let after = (await state.get<string>(CURSOR_KEY)) ?? "";
        let linked = 0;
        let done = false;
        /* oxlint-disable no-await-in-loop -- Each page continues after the last one. */
        while (Date.now() < deadlineMs) {
          const users = await listUserPage(app, after);
          if (users.length === 0) {
            done = true;
            break;
          }
          const linkedProviders = await listLinkedProviders(
            app,
            users.map((user) => user.id),
            providers,
          );
          const counts = await mapBounded(users, (user) =>
            linkUserAccounts(
              app,
              tokenStore,
              user,
              providers.filter(
                (provider) => !linkedProviders.has(`${user.id}:${provider}`),
              ),
            ),
          );
          linked += counts.reduce((sum, count) => sum + count, 0);
          after = users.at(-1)!.id;
          await state.set(CURSOR_KEY, after, CURSOR_TTL_MS);
        }
        /* oxlint-enable no-await-in-loop */
        if (done) {
          await state.set(DONE_KEY, "done", DONE_TTL_MS);
          await state.delete(CURSOR_KEY);
        }
        setSpanAttributes({
          "app.identities.legacy_oauth_account_links.linked.count": linked,
          "app.identities.legacy_oauth_account_links.outcome": done
            ? "completed"
            : "budget_exceeded",
        });
      },
    );
  } finally {
    await state.delete(CLAIM_KEY);
  }
}
