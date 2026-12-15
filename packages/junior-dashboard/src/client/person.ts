import type { ActorIdentity } from "@sentry/junior/api/schema";

export type Person = {
  avatarUrl?: string | undefined;
  email?: string | undefined;
  name: string;
};

export function personFromActor(
  actor: ActorIdentity | undefined,
): Person | undefined {
  const name =
    actor?.fullName?.trim() ||
    actor?.slackUserName?.trim() ||
    actor?.email?.trim();
  if (!actor || !name) return undefined;
  return { avatarUrl: actor.avatarUrl, email: actor.email, name };
}

export function personFromUser(user: {
  avatarUrl?: string | undefined;
  displayName?: string | undefined;
  email: string;
}): Person {
  return {
    avatarUrl: user.avatarUrl,
    email: user.email,
    name: user.displayName?.trim() || user.email,
  };
}

export function automationCreator(automation: {
  createdBy: string;
  createdByAvatarUrl?: string | undefined;
  createdByEmail?: string | undefined;
}): Person {
  return {
    avatarUrl: automation.createdByAvatarUrl,
    email: automation.createdByEmail,
    name: automation.createdBy,
  };
}
