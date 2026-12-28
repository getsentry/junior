import type { AppMentionEvent, GenericMessageEvent } from "@slack/types";
import { CACHE_LOAD_TIMEOUT_MS } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import * as z from "zod";
import type { SlackChannelScope } from "@/chat/ingress/slack-payload";
import { getWorkspaceTeamId } from "@/chat/slack/workspace-context";
import {
  parseSlackTeamId,
  parseSlackUserId,
  slackBotIdSchema,
  type SlackBotId,
  type SlackUserId,
} from "@/chat/slack-format/ids";
import { lookupSlackBot, lookupSlackUserProfile } from "@/chat/slack/users";
import { createCache } from "@/chat/state/cache";
import type { AppContext } from "@/app/context-types";

const MEMBER_TTL_MS = 5 * 60 * 1000;
const NON_MEMBER_TTL_MS = 30 * 1000;

const authorTeamSchema = z.object({
  user_team: z.string().optional(),
  source_team: z.string().optional(),
  user: z.unknown().optional(),
}) satisfies z.ZodType<Pick<AppMentionEvent, "user_team" | "source_team">>;

export async function isSlackWorkspaceMember(
  app: Pick<AppContext, "config">,
  raw: unknown,
  state: StateAdapter,
): Promise<boolean> {
  const workspaceTeamId = getWorkspaceTeamId();
  if (!workspaceTeamId) return false;
  const parsed = authorTeamSchema.safeParse(raw);
  if (!parsed.success) return false;

  const event = parsed.data;
  const userId = parseSlackUserId(event.user);
  if (!userId) return false;
  const cache = createCache(state, "core");
  const key = `slack:membership:${workspaceTeamId}:${userId}`;
  const authorTeam = parseSlackTeamId(event.user_team);
  if (authorTeam === workspaceTeamId) return true;
  if (
    event.user_team !== undefined &&
    !authorTeam &&
    !/^E[A-Z0-9]+$/.test(event.user_team)
  ) {
    return false;
  }

  if (authorTeam !== undefined) {
    return await cache.getOrLoad(
      key,
      async () => ({ value: false, ttlMs: NON_MEMBER_TTL_MS }),
      { refresh: true },
    );
  }
  return await isCachedWorkspaceUser(app, userId, workspaceTeamId, state);
}

async function isCachedWorkspaceUser(
  app: Pick<AppContext, "config">,
  userId: SlackUserId,
  workspaceTeamId: string,
  state: StateAdapter,
): Promise<boolean> {
  const cache = createCache(state, "core");
  return await cache.getOrLoad(
    `slack:membership:${workspaceTeamId}:${userId}`,
    async () => {
      const user = await lookupSlackUserProfile(
        app,
        userId,
        AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
      );
      const authorTeam = parseSlackTeamId(user.team_id);
      if (user.id !== userId || !authorTeam) return { value: false };
      const member = authorTeam === workspaceTeamId && !user.is_deleted;
      return {
        value: member,
        ttlMs: member ? MEMBER_TTL_MS : NON_MEMBER_TTL_MS,
      };
    },
  );
}

type BotProfile = NonNullable<GenericMessageEvent["bot_profile"]>;

type SlackBotRecord =
  | { kind: "bot_user"; userId: SlackUserId }
  | { kind: "classic" }
  | { kind: "none" };

const botPostSchema = z.object({
  bot_id: slackBotIdSchema,
  bot_profile: z
    .object({
      deleted: z.boolean(),
      id: z.string(),
      team_id: z.string(),
    })
    .optional() satisfies z.ZodType<
    Pick<BotProfile, "deleted" | "id" | "team_id"> | undefined
  >,
  user: z.undefined().optional(),
});

export async function slackWorkspaceBotId(
  app: Pick<AppContext, "config">,
  raw: unknown,
  channelScope: SlackChannelScope,
  state: StateAdapter,
): Promise<SlackBotId | undefined> {
  const workspaceTeamId = getWorkspaceTeamId();
  if (
    !workspaceTeamId ||
    (channelScope !== "workspace" && channelScope !== "enterprise")
  ) {
    return undefined;
  }
  const parsed = botPostSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const botId = parsed.data.bot_id;
  const profile = parsed.data.bot_profile;
  if (profile) {
    return profile.id === botId &&
      profile.team_id === workspaceTeamId &&
      !profile.deleted
      ? botId
      : undefined;
  }
  const cache = createCache(state, "core");
  const bot = await cache.getOrLoad<SlackBotRecord>(
    `slack:bot:${workspaceTeamId}:${botId}`,
    async () => {
      const bot = await lookupSlackBot(
        app,
        botId,
        AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
      );
      if (!bot || bot.deleted) {
        return { value: { kind: "none" }, ttlMs: NON_MEMBER_TTL_MS };
      }
      if (bot.id !== botId) return { value: { kind: "none" } };
      if (bot.user_id === undefined) {
        return { value: { kind: "classic" }, ttlMs: MEMBER_TTL_MS };
      }
      const userId = parseSlackUserId(bot.user_id);
      if (!userId) return { value: { kind: "none" } };
      return { value: { kind: "bot_user", userId }, ttlMs: MEMBER_TTL_MS };
    },
  );
  const accepted =
    bot.kind === "bot_user"
      ? await isCachedWorkspaceUser(app, bot.userId, workspaceTeamId, state)
      : bot.kind === "classic" && channelScope === "workspace";
  return accepted ? botId : undefined;
}
