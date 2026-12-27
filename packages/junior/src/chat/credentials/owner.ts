import type { User } from "@sentry/junior-plugin-api";
import { webActorUserIds } from "./legacy-web-actor-id";

export function credentialUserIds(user: User): string[] {
  return [
    ...webActorUserIds(user),
    ...user.identities.flatMap(({ provider, providerSubjectId }) =>
      provider === "slack" ? [providerSubjectId] : [],
    ),
  ];
}
