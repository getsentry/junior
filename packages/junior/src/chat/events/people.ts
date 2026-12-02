import type { AppContext } from "@/app/context-types";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { EventPerson } from "@sentry/junior-plugin-api";
import { normalizeIdentityEmail } from "@/chat/identities/identity";
import { slackMention } from "@/chat/slack/mrkdwn";
import { juniorIdentities } from "@/db/schema";

const linkedSlackIdentity = alias(juniorIdentities, "event_people_slack");

function personKey(person: EventPerson): string {
  return "email" in person
    ? `email:${normalizeIdentityEmail(person.email)}`
    : `${person.provider}:${person.handle.toLowerCase()}`;
}

function personCondition(person: EventPerson) {
  if ("email" in person) {
    return and(
      eq(juniorIdentities.emailVerified, true),
      eq(
        juniorIdentities.emailNormalized,
        normalizeIdentityEmail(person.email)!,
      ),
    );
  }
  return and(
    eq(juniorIdentities.provider, person.provider),
    sql`lower(${juniorIdentities.handle}) = lower(${person.handle})`,
  );
}

/**
 * Read the Slack users in one workspace whose linked User has an identity that
 * matches `condition`, by person key. A key with more than one Slack user is
 * ambiguous, so callers must not mention it.
 */
async function readLinkedSlackUsers(
  app: Pick<AppContext, "sql">,
  condition: SQL | undefined,
  slackTeamId: string,
): Promise<Map<string, Set<string>>> {
  const rows = await app.sql
    .db()
    .select({
      emailNormalized: juniorIdentities.emailNormalized,
      emailVerified: juniorIdentities.emailVerified,
      handle: juniorIdentities.handle,
      provider: juniorIdentities.provider,
      slackUserId: linkedSlackIdentity.providerSubjectId,
    })
    .from(juniorIdentities)
    .innerJoin(
      linkedSlackIdentity,
      and(
        eq(linkedSlackIdentity.userId, juniorIdentities.userId),
        eq(linkedSlackIdentity.kind, "user"),
        eq(linkedSlackIdentity.provider, "slack"),
        eq(linkedSlackIdentity.providerTenantId, slackTeamId),
      ),
    )
    .where(and(eq(juniorIdentities.kind, "user"), condition));

  const slackUsersByKey = new Map<string, Set<string>>();
  const add = (key: string, slackUserId: string) => {
    const users = slackUsersByKey.get(key) ?? new Set<string>();
    users.add(slackUserId);
    slackUsersByKey.set(key, users);
  };
  for (const row of rows) {
    if (row.handle) {
      add(`${row.provider}:${row.handle.toLowerCase()}`, row.slackUserId);
    }
    if (row.emailVerified && row.emailNormalized) {
      add(`email:${row.emailNormalized}`, row.slackUserId);
    }
  }
  return slackUsersByKey;
}

function soleMention(users: Set<string> | undefined): string | undefined {
  return users?.size === 1 ? slackMention([...users][0]!) : undefined;
}

// `@handle` words, as most providers write account mentions.
const HANDLE_MENTION_PATTERN =
  /(?<![\w.@/-])@([A-Za-z0-9][A-Za-z0-9_.-]*[A-Za-z0-9]|[A-Za-z0-9])/g;
const MAX_REPLY_HANDLES = 50;

/**
 * Resolve the `@handle` words in reply text to Slack mentions of known people
 * in one Slack workspace, by `provider:handle` key in lowercase. A handle
 * resolves only when exactly one linked Slack user has it for that provider.
 * Plugins pick the provider when they format the reply.
 */
export async function resolveHandleMentions(
  app: Pick<AppContext, "sql">,
  text: string,
  slackTeamId: string,
): Promise<Map<string, string>> {
  const handles = [
    ...new Set(
      [...text.matchAll(HANDLE_MENTION_PATTERN)].map((match) =>
        match[1]!.toLowerCase(),
      ),
    ),
  ].slice(0, MAX_REPLY_HANDLES);
  if (handles.length === 0) return new Map();
  const slackUsersByKey = await readLinkedSlackUsers(
    app,
    inArray(sql`lower(${juniorIdentities.handle})`, handles),
    slackTeamId,
  );
  const mentions = new Map<string, string>();
  for (const [key, users] of slackUsersByKey) {
    const mention = soleMention(users);
    if (mention && !key.startsWith("email:")) mentions.set(key, mention);
  }
  return mentions;
}

/**
 * Resolve the Event people to Slack mentions through linked user identities
 * in one Slack workspace, with one query. Returns them in input order, with
 * no duplicates.
 *
 * A person resolves only when exactly one linked Slack user in that workspace
 * matches. Core drops unlinked and ambiguous people, so a provider value never
 * guesses a mention. The Event author is not resolved here: a handle can be
 * renamed or reused, so only the trust decision names the author.
 */
export async function resolveEventMentions(
  app: Pick<AppContext, "sql">,
  people: readonly EventPerson[],
  slackTeamId: string,
): Promise<string[]> {
  if (people.length === 0) return [];

  const slackUsersByKey = await readLinkedSlackUsers(
    app,
    or(...people.map(personCondition)),
    slackTeamId,
  );
  const mentions: string[] = [];
  for (const person of people) {
    const mention = soleMention(slackUsersByKey.get(personKey(person)));
    if (mention && !mentions.includes(mention)) mentions.push(mention);
  }
  return mentions;
}
