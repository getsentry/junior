import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { logWarn } from "@/chat/logging";
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { parseAvatarUrl } from "@/chat/identities/avatar";
import { upsertIdentity } from "@/chat/identities/sql";
import { getStateValues, setStateValues } from "@/chat/state/adapter";
import { juniorIdentities } from "@/db/schema";
import { mapBounded } from "@/fan-out";

interface SlackUserLookupResult {
  userName?: string | undefined;
  fullName?: string | undefined;
  email?: string | undefined;
  avatarUrl?: string;
  timezone?: string | undefined;
  isBot?: boolean;
  isGuest?: boolean;
}

const slackUserInfoSchema = z.object({
  ok: z.literal(true),
  user: z.object({
    is_bot: z.boolean().nullish(),
    is_restricted: z.boolean().nullish(),
    is_ultra_restricted: z.boolean().nullish(),
    name: z.string().nullish(),
    tz: z.string().nullish(),
    profile: z
      .object({
        email: z.string().nullish(),
        image_512: z.string().nullish(),
        is_custom_image: z.boolean().nullish(),
        real_name: z.string().nullish(),
      })
      .optional(),
  }),
});

const USER_CACHE_TTL_MS = 5 * 60 * 1000;
export type SlackUserCache = Map<
  string,
  { value: SlackUserLookupResult; expiresAt: number }
>;

function userCacheKey(teamId: string, userId: string): string {
  return `${teamId}:${userId}`;
}

function readFromCache(
  app: Pick<AppContext, "slackUsers">,
  teamId: string,
  userId: string,
): SlackUserLookupResult | null {
  const userCache = app.slackUsers;
  const hit = userCache.get(userCacheKey(teamId, userId));
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    userCache.delete(userCacheKey(teamId, userId));
    return null;
  }
  return hit.value;
}

function writeToCache(
  app: Pick<AppContext, "slackUsers">,
  teamId: string,
  userId: string,
  value: SlackUserLookupResult,
): void {
  app.slackUsers.set(userCacheKey(teamId, userId), {
    value,
    expiresAt: Date.now() + USER_CACHE_TTL_MS,
  });
}

export async function lookupSlackUser(
  app: Pick<AppContext, "config" | "slackUsers">,
  teamId: string,
  userId?: string,
): Promise<SlackUserLookupResult | null> {
  if (!teamId || !userId) {
    return null;
  }

  const cached = readFromCache(app, teamId, userId);
  if (cached) {
    return cached;
  }

  const token = app.config.slack.botToken;
  if (!token) {
    return null;
  }

  try {
    const response = await fetch(
      `https://slack.com/api/users.info?user=${encodeURIComponent(userId)}`,
      {
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    );

    if (!response.ok) {
      logWarn("slack.user.lookup.failed", {
        "app.slack.user_id": userId,
        "app.slack.team_id": teamId,
        "http.response.status_code": response.status,
      });
      return null;
    }

    const parsed = slackUserInfoSchema.safeParse(await response.json());
    if (!parsed.success) {
      return null;
    }
    const payload = parsed.data;
    const userName = payload.user.name?.trim() || undefined;
    const fullName = payload.user.profile?.real_name?.trim() || undefined;
    const avatarUrl = payload.user.profile?.is_custom_image
      ? parseAvatarUrl(payload.user.profile.image_512, "slack")
      : undefined;

    const result: SlackUserLookupResult = {
      userName,
      fullName,
      email: payload.user.profile?.email?.trim() || undefined,
      ...(avatarUrl ? { avatarUrl } : undefined),
      timezone: payload.user.tz?.trim() || undefined,
      ...(payload.user.is_bot ? { isBot: true } : undefined),
    };
    const { is_restricted, is_ultra_restricted } = payload.user;
    if (
      typeof is_restricted === "boolean" &&
      typeof is_ultra_restricted === "boolean"
    ) {
      result.isGuest = is_restricted || is_ultra_restricted;
    }
    writeToCache(app, teamId, userId, result);
    return result;
  } catch (error) {
    logWarn("slack.user.lookup.failed", {
      "app.slack.user_id": userId,
      "app.slack.team_id": teamId,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export interface SlackUserNames {
  fullName?: string | undefined;
  userName?: string | undefined;
}

const USER_NAMES_SHARED_TTL_MS = 24 * 60 * 60 * 1000;
const USER_NAMES_LOOKUP_CONCURRENCY = 5;

const sharedUserNamesSchema = z.object({
  fullName: z.string().optional(),
  userName: z.string().optional(),
});

function sharedUserNamesKey(teamId: string, userId: string): string {
  return `slack-user-names:${teamId}:${userId}`;
}

export async function lookupSlackUserNames(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  teamId: string,
  userIds: readonly string[],
): Promise<Map<string, SlackUserNames>> {
  const names = new Map<string, SlackUserNames>();
  if (userIds.length === 0) return names;

  const state = app.state;
  const shared = await getStateValues(
    state,
    userIds.map((userId) => sharedUserNamesKey(teamId, userId)),
  );
  const missing: string[] = [];
  for (const [index, userId] of userIds.entries()) {
    const parsed = sharedUserNamesSchema.safeParse(shared[index]);
    if (parsed.success) {
      names.set(userId, parsed.data);
    } else {
      missing.push(userId);
    }
  }

  const profiles = await mapBounded(
    missing,
    (userId) => lookupSlackUser(app, teamId, userId),
    USER_NAMES_LOOKUP_CONCURRENCY,
  );
  const found: Array<{ key: string; value: SlackUserNames }> = [];
  for (const [index, userId] of missing.entries()) {
    const profile = profiles[index];
    if (!profile) continue;
    const value: SlackUserNames = {
      ...(profile.fullName ? { fullName: profile.fullName } : undefined),
      ...(profile.userName ? { userName: profile.userName } : undefined),
    };
    names.set(userId, value);
    found.push({ key: sharedUserNamesKey(teamId, userId), value });
  }
  await setStateValues(state, found, USER_NAMES_SHARED_TTL_MS);
  return names;
}

export async function saveSlackUserNames(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  teamId: string,
  userIds: readonly string[],
): Promise<void> {
  if (userIds.length === 0) return;
  const named = await app.sql
    .db()
    .select({ userId: juniorIdentities.providerSubjectId })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, "slack"),
        eq(juniorIdentities.providerTenantId, teamId),
        inArray(juniorIdentities.providerSubjectId, [...userIds]),
        or(
          isNotNull(juniorIdentities.displayName),
          isNotNull(juniorIdentities.handle),
        ),
      ),
    );
  const known = new Set(named.map((row) => row.userId));
  await mapBounded(
    [...new Set(userIds)].filter((userId) => !known.has(userId)),
    async (userId) => {
      const profile = await lookupSlackUser(app, teamId, userId);
      if (!profile?.fullName && !profile?.userName) return;
      await upsertIdentity(
        app,
        app.sql,
        {
          kind: profile.isBot ? "service" : "user",
          provider: "slack",
          providerTenantId: teamId,
          providerSubjectId: userId,
          displayName: profile.fullName,
          handle: profile.userName,
          metadata: { platform: "slack" },
        },
        Date.now(),
      );
    },
    USER_NAMES_LOOKUP_CONCURRENCY,
  );
}
