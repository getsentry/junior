import type { StateAdapter } from "chat";
import { and, eq } from "drizzle-orm";
import type {
  Actor,
  LocalActor,
  SlackActor,
  SystemActor,
  WebActor,
} from "@/chat/actor";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorIdentities } from "@/db/schema";
import type { IdentityUpsert } from "@/records/identity";
import { normalizeIdentityEmail } from "@/chat/identity-email";
import { upsertIdentity } from "./sql";

export const SYSTEM_IDENTITY_ID = "system";

function usesSystemIdentity(actor: Actor): actor is LocalActor | SystemActor {
  return actor.platform === "local" || actor.platform === "system";
}

function identityKey(actor: SlackActor | WebActor): IdentityUpsert | undefined {
  switch (actor.platform) {
    case "slack":
      return {
        kind: "user",
        provider: "slack",
        providerTenantId: actor.teamId,
        providerSubjectId: actor.userId,
        ...(actor.fullName ? { displayName: actor.fullName } : undefined),
        ...(actor.userName ? { handle: actor.userName } : undefined),
        ...(actor.email
          ? { email: actor.email, emailVerified: true }
          : undefined),
        metadata: { platform: "slack" },
      };
    case "web": {
      /*
       * TODO(dcramer): Look up the viewer User's `google` Identity instead of
       * the `junior/<email>` row.
       */
      const email = normalizeIdentityEmail(actor.email);
      if (!email) {
        return undefined;
      }
      return {
        kind: "user",
        provider: "junior",
        providerSubjectId: email,
        email,
        emailVerified: true,
        ...(actor.fullName ? { displayName: actor.fullName } : undefined),
        metadata: { platform: "web" },
      };
    }
  }
}

export async function resolveActorIdentityId(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  actor: Actor,
  nowMs: number = Date.now(),
): Promise<string | undefined> {
  if (usesSystemIdentity(actor)) {
    return SYSTEM_IDENTITY_ID;
  }
  const key = identityKey(actor);
  return key ? (await upsertIdentity(app, executor, key, nowMs)).id : undefined;
}

export async function saveActorAvatar(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  actor: SlackActor,
  avatarUrl: string | null,
  nowMs: number = Date.now(),
): Promise<void> {
  const key = identityKey(actor);
  if (key) await upsertIdentity(app, executor, { ...key, avatarUrl }, nowMs);
}

export async function findActorIdentityId(
  db: JuniorDatabase,
  actor: Actor,
): Promise<string | undefined> {
  if (usesSystemIdentity(actor)) {
    return SYSTEM_IDENTITY_ID;
  }
  const key = identityKey(actor);
  if (!key) {
    return undefined;
  }
  const rows = await db
    .select({ id: juniorIdentities.id })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, key.provider),
        eq(juniorIdentities.providerTenantId, key.providerTenantId ?? ""),
        eq(juniorIdentities.providerSubjectId, key.providerSubjectId),
      ),
    )
    .limit(1);
  return rows[0]?.id;
}
