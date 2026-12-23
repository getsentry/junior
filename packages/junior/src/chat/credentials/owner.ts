import type { User } from "@sentry/junior-plugin-api";
import { webActorUserIds } from "@/threads/legacy-web-actor-id";

export function credentialUserIds(user: User): string[] {
  return [
    ...webActorUserIds(user),
    ...user.identities.flatMap((identity) =>
      identity.provider === "slack" ? [identity.providerSubjectId] : [],
    ),
  ];
}
