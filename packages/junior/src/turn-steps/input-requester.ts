import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";

export function inputRequesterIdentityId(input: {
  actorIdentityId?: string | null | undefined;
  requesterIdentityId?: string | null | undefined;
}): string | undefined {
  if (input.requesterIdentityId) return input.requesterIdentityId;
  return input.actorIdentityId && input.actorIdentityId !== SYSTEM_IDENTITY_ID
    ? input.actorIdentityId
    : undefined;
}
