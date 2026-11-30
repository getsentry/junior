import type { AppContext } from "@/app/context-types";
import type { SlackActor } from "@/chat/actor";
import { getSqlExecutor } from "@/chat/db";
import { saveActorAvatar } from "@/chat/identities/actor";
import { lookupSlackUser } from "@/chat/slack/user";

// Save each person's Slack photo at most once a day, not on every Turn.
const AVATAR_SAVE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The state key that marks a saved Slack photo for one Slack user. */
export function slackAvatarSavedKey(teamId: string, userId: string): string {
  return `junior:slack:avatar-saved:${teamId}:${userId}`;
}

/**
 * Save the Slack photo of one Slack Actor on their Slack Identity. Slack
 * Turns call this, so the saved photo follows profile changes within a day.
 */
export async function saveSlackActorAvatar(
  app: Pick<AppContext, "state">,
  actor: SlackActor,
): Promise<void> {
  const state = app.state;
  const savedKey = slackAvatarSavedKey(actor.teamId, actor.userId);
  if (await state.get(savedKey)) return;
  const profile = await lookupSlackUser(actor.teamId, actor.userId);
  // A failed lookup says nothing about the photo, so keep the saved one and
  // try again on the next Turn.
  if (!profile) return;
  await saveActorAvatar(getSqlExecutor(), actor, profile.avatarUrl ?? null);
  await state.set(savedKey, true, AVATAR_SAVE_INTERVAL_MS);
}
