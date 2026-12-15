import type { AppContext } from "@/app/context-types";
import type { SlackActor } from "@/chat/actor";
import { saveActorAvatar } from "@/chat/identities/actor";
import { lookupSlackUser } from "@/chat/slack/user";

const AVATAR_SAVE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function slackAvatarSavedKey(teamId: string, userId: string): string {
  return `junior:slack:avatar-saved:${teamId}:${userId}`;
}

export async function saveSlackActorAvatar(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  actor: SlackActor,
): Promise<void> {
  const state = app.state;
  const savedKey = slackAvatarSavedKey(actor.teamId, actor.userId);
  if (await state.get(savedKey)) return;
  const profile = await lookupSlackUser(app, actor.teamId, actor.userId);
  if (!profile) return;
  await saveActorAvatar(app, app.sql, actor, profile.avatarUrl ?? null);
  await state.set(savedKey, true, AVATAR_SAVE_INTERVAL_MS);
}
