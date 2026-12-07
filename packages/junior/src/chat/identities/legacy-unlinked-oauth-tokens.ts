/**
 * One-time heartbeat migration: delete each OAuth token whose person has no
 * linked identity for its provider, such as tokens saved before the callback
 * linked accounts (#1359, #2201). The person connects again, and the callback
 * links the account. TODO(dcramer): Delete after it completes everywhere.
 */
import type { AppContext } from "@/app/context-types";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { juniorIdentities, juniorUsers } from "@/db/schema";
import { legacyWebActorUserId } from "@/chat/conversations/legacy-web-actor-id";
import { StateAdapterTokenStore } from "@/chat/credentials/state-adapter-token-store";
import { mapBounded } from "@/core/fan-out";
import { withSpan } from "@/chat/logging";
import { getOAuthAccountProviders } from "@/chat/plugins/credential-hooks";
import { isNativeIdentityProvider } from "./identity";

const KEY_PREFIX = "junior:identities:legacy_unlinked_oauth_tokens";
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

/** Return `userId:provider` for each linked provider identity. */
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

/** Delete the person's tokens for each provider they have no identity for. */
async function expireUserTokens(
  tokenStore: StateAdapterTokenStore,
  user: UserPageRow,
  providers: string[],
): Promise<number> {
  const keys = [
    ...user.slackUserIds,
    user.id,
    legacyWebActorUserId(user.email),
  ];
  const slots = providers.flatMap((provider) =>
    keys.map((key) => ({ key, provider })),
  );
  const expired = await mapBounded(slots, async ({ key, provider }) => {
    if (!(await tokenStore.get(key, provider))) return false;
    await tokenStore.delete(key, provider);
    return true;
  });
  return expired.filter(Boolean).length;
}

/** Expire OAuth tokens that reached no linked identity. */
export async function runLegacyUnlinkedOAuthTokenExpiry(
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
      "identities.legacy_unlinked_oauth_tokens",
      "identities.legacy_unlinked_oauth_tokens",
      {},
      async (setSpanAttributes) => {
        let after = (await state.get<string>(CURSOR_KEY)) ?? "";
        let expired = 0;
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
            expireUserTokens(
              tokenStore,
              user,
              providers.filter(
                (provider) => !linkedProviders.has(`${user.id}:${provider}`),
              ),
            ),
          );
          expired += counts.reduce((sum, count) => sum + count, 0);
          after = users.at(-1)!.id;
          await state.set(CURSOR_KEY, after, CURSOR_TTL_MS);
        }
        /* oxlint-enable no-await-in-loop */
        if (done) {
          await state.set(DONE_KEY, "done", DONE_TTL_MS);
          await state.delete(CURSOR_KEY);
        }
        setSpanAttributes({
          "app.identities.legacy_unlinked_oauth_tokens.expired.count": expired,
          "app.identities.legacy_unlinked_oauth_tokens.outcome": done
            ? "completed"
            : "partial",
        });
      },
    );
  } finally {
    await state.delete(CLAIM_KEY);
  }
}
