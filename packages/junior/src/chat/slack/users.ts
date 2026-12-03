import type { UsersInfoResponse } from "@slack/web-api";
import * as z from "zod";
import {
  getSlackClient,
  SlackActionError,
  withSlackRetries,
} from "@/chat/slack/client";
import type { SlackBotId, SlackUserId } from "@/chat/slack/ids";
import type { AppContext } from "@/app/context-types";

/** Normalized Slack user profile with custom fields from the Slack workspace. */
export interface SlackUserProfile {
  id: string;
  team_id?: string | undefined;
  name?: string | undefined;
  real_name?: string | undefined;
  display_name?: string | undefined;
  title?: string | undefined;
  email?: string | undefined;
  status_text?: string | undefined;
  status_emoji?: string | undefined;
  avatar_url?: string | undefined;
  is_bot: boolean;
  is_deleted: boolean;
  timezone?: string | undefined;
  profile_fields?: Array<{
    id: string;
    label?: string | undefined;
    value?: string | undefined;
    alt?: string | undefined;
  }>;
}

type SlackUserRaw = NonNullable<UsersInfoResponse["user"]>;

// Web API user types omit custom profile fields or type them as {}.
// Validate this extension without replacing the SDK's user contract.
const profileFieldsSchema = z.object({
  fields: z
    .record(
      z.string(),
      z
        .object({
          value: z.string().optional(),
          alt: z.string().optional(),
          label: z.string().optional(),
        })
        .nullable(),
    )
    .nullish(),
});

function normalizeUser(raw: SlackUserRaw): SlackUserProfile {
  const rawFields = profileFieldsSchema.parse(raw.profile ?? {}).fields;
  const profileFields: SlackUserProfile["profile_fields"] = [];

  if (rawFields) {
    for (const [id, field] of Object.entries(rawFields)) {
      if (!field) continue;
      profileFields.push({
        id,
        label: field.label || undefined,
        value: field.value || undefined,
        alt: field.alt || undefined,
      });
    }
  }

  return {
    id: raw.id ?? "",
    team_id: raw.team_id || undefined,
    name: raw.name || undefined,
    real_name: raw.real_name || raw.profile?.real_name || undefined,
    display_name: raw.profile?.display_name || undefined,
    title: raw.profile?.title || undefined,
    email: raw.profile?.email || undefined,
    status_text: raw.profile?.status_text ?? undefined,
    status_emoji: raw.profile?.status_emoji ?? undefined,
    avatar_url: raw.profile?.image_512 || undefined,
    is_bot: raw.is_bot ?? false,
    is_deleted: raw.deleted ?? false,
    timezone: raw.tz || undefined,
    ...(profileFields.length > 0
      ? { profile_fields: profileFields }
      : undefined),
  };
}

function normalizeNameTokens(value: string): string[] {
  // Keep letters across scripts/accents; only split on punctuation and spaces.
  return value
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function nameFields(user: SlackUserRaw): string[] {
  return [
    user.name ?? "",
    user.profile?.display_name ?? "",
    user.real_name ?? user.profile?.real_name ?? "",
  ]
    .map((value) => value.toLowerCase().trim())
    .filter(Boolean);
}

/** Look up a Slack user by ID, returning the full profile including custom fields. */
export async function lookupSlackUserProfile(
  app: Pick<AppContext, "config">,
  userId: SlackUserId,
  signal?: AbortSignal,
): Promise<SlackUserProfile> {
  const client = getSlackClient(app);
  const result = await withSlackRetries(
    () => client.users.info({ user: userId }),
    3,
    { action: "users.info", signal },
  );

  const user = result.user;
  if (!user) {
    throw new Error(`Slack users.info returned no user for ${userId}`);
  }

  return normalizeUser(user);
}

/**
 * Look up one Slack user who is a current human member of a workspace.
 *
 * Returns undefined for a user that Slack cannot find, a deleted user, a bot,
 * or a user of another workspace. Other lookup errors propagate.
 */
export async function lookupActiveSlackWorkspaceMember(
  app: Pick<AppContext, "config">,
  userId: SlackUserId,
  teamId: string,
  signal?: AbortSignal,
): Promise<SlackUserProfile | undefined> {
  let user: SlackUserProfile;
  try {
    user = await lookupSlackUserProfile(app, userId, signal);
  } catch (error: unknown) {
    if (
      error instanceof SlackActionError &&
      error.apiError === "user_not_found"
    ) {
      return undefined;
    }
    throw error;
  }
  return user.id === userId &&
    user.team_id === teamId &&
    !user.is_deleted &&
    !user.is_bot
    ? user
    : undefined;
}

/** Look up a Slack bot by ID. Returns undefined when Slack has no such bot. */
export async function lookupSlackBot(
  app: Pick<AppContext, "config">,
  botId: SlackBotId,
  signal?: AbortSignal,
) {
  try {
    const result = await withSlackRetries(
      () => getSlackClient(app).bots.info({ bot: botId }),
      3,
      { action: "bots.info", signal },
    );
    return result.bot;
  } catch (error) {
    if (
      error instanceof SlackActionError &&
      error.apiError === "bot_not_found"
    ) {
      return undefined;
    }
    throw error;
  }
}

/** Look up a Slack user by email. Returns null when no user matches. */
export async function lookupSlackUserByEmail(
  app: Pick<AppContext, "config">,
  email: string,
): Promise<SlackUserProfile | null> {
  const client = getSlackClient(app);

  let result;
  try {
    result = await withSlackRetries(
      () => client.users.lookupByEmail({ email }),
      3,
      { action: "users.lookupByEmail" },
    );
  } catch (error: unknown) {
    if (
      error instanceof SlackActionError &&
      error.apiError === "users_not_found"
    ) {
      return null;
    }
    throw error;
  }

  const user = result.user;
  if (!user) {
    return null;
  }

  return normalizeUser(user);
}

export interface SlackUserSearchResult {
  users: SlackUserProfile[];
  searched_pages: number;
  searched_user_count: number;
  truncated: boolean;
}

/**
 * Rank Slack name-search quality for one candidate.
 * Exact field and token matches beat field prefixes so a display-name prefix
 * cannot outrank a real-name first-name hit.
 */
function scoreNameMatch(user: SlackUserRaw, query: string): number {
  const queryLower = query.toLowerCase().trim();
  if (!queryLower) return 0;

  const fields = nameFields(user);
  if (fields.length === 0) return 0;

  let best = 0;
  const queryTokens = normalizeNameTokens(queryLower);

  for (const field of fields) {
    if (field === queryLower) {
      best = Math.max(best, 100);
      continue;
    }
    if (field.startsWith(queryLower)) {
      best = Math.max(best, 70);
    } else if (field.includes(queryLower)) {
      best = Math.max(best, 25);
    }

    const tokens = normalizeNameTokens(field);
    for (const token of tokens) {
      if (token === queryLower) {
        best = Math.max(best, 85);
      } else if (token.startsWith(queryLower)) {
        best = Math.max(best, 60);
      }
    }

    // Multi-token queries like "colin kawai" should beat single-token ties.
    if (
      queryTokens.length > 1 &&
      queryTokens.every((queryToken) =>
        tokens.some(
          (token) => token === queryToken || token.startsWith(queryToken),
        ),
      )
    ) {
      best = Math.max(best, 95);
    }
  }

  return best;
}

function compareNameMatches(
  left: { user: SlackUserRaw; score: number },
  right: { user: SlackUserRaw; score: number },
): number {
  if (right.score !== left.score) return right.score - left.score;
  return (left.user.name ?? "").localeCompare(right.user.name ?? "");
}

async function listWorkspaceUsers(
  app: Pick<AppContext, "config">,
  options: {
    maxPages: number;
    includeDeleted: boolean;
    includeBots: boolean;
    score: (member: SlackUserRaw) => number;
  },
): Promise<{
  matches: Array<{ user: SlackUserRaw; score: number }>;
  searched_pages: number;
  searched_user_count: number;
  truncated: boolean;
}> {
  const client = getSlackClient(app);
  const matches: Array<{ user: SlackUserRaw; score: number }> = [];
  let cursor: string | undefined;
  let pages = 0;
  let totalScanned = 0;

  /* oxlint-disable no-await-in-loop -- Each page starts at the cursor of the page before. */
  while (pages < options.maxPages) {
    pages++;

    const result = await withSlackRetries(
      () =>
        client.users.list({
          limit: 200,
          ...(cursor ? { cursor } : undefined),
        }),
      3,
      { action: "users.list" },
    );

    const members = result.members ?? [];
    totalScanned += members.length;

    for (const member of members) {
      if (!options.includeDeleted && member.deleted) continue;
      if (!options.includeBots && member.is_bot) continue;
      if (member.id === "USLACKBOT") continue;

      const score = options.score(member);
      if (score <= 0) continue;
      matches.push({ user: member, score });
    }

    const nextCursor = result.response_metadata?.next_cursor;
    if (!nextCursor) {
      cursor = undefined;
      break;
    }
    cursor = nextCursor;
  }
  /* oxlint-enable no-await-in-loop */

  return {
    matches,
    searched_pages: pages,
    searched_user_count: totalScanned,
    // True only when we hit the page cap with more data remaining.
    truncated: pages >= options.maxPages && Boolean(cursor),
  };
}

/** Search workspace users by name with bounded pagination through `users.list`. */
export async function searchSlackUsers(
  app: Pick<AppContext, "config">,
  options: {
    query: string;
    limit?: number;
    maxPages?: number;
    includeDeleted?: boolean;
    includeBots?: boolean;
  },
): Promise<SlackUserSearchResult> {
  const {
    query,
    limit = 10,
    maxPages = 3,
    includeDeleted = false,
    includeBots = false,
  } = options;
  const queryLower = query.toLowerCase().trim();
  const listed = await listWorkspaceUsers(app, {
    maxPages,
    includeDeleted,
    includeBots,
    score: (member) => scoreNameMatch(member, queryLower),
  });

  listed.matches.sort(compareNameMatches);

  return {
    users: listed.matches.slice(0, limit).map((m) => normalizeUser(m.user)),
    searched_pages: listed.searched_pages,
    searched_user_count: listed.searched_user_count,
    truncated: listed.truncated,
  };
}
