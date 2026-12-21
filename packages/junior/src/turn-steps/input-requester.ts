import type { Actor } from "@sentry/junior-plugin-api";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";

export function inputRequesterIdentityId(input: {
  actor: Actor;
  actorIdentityId: string | null | undefined;
  requesterIdentityId?: string | null | undefined;
}): string | undefined {
  if (input.requesterIdentityId) return input.requesterIdentityId;
  return input.actor.platform === "system" ||
    input.actorIdentityId === SYSTEM_IDENTITY_ID
    ? undefined
    : (input.actorIdentityId ?? undefined);
}
