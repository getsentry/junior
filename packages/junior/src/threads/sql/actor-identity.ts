import type { StateAdapter } from "chat";
import { eq } from "drizzle-orm";
import type { Actor } from "@/chat/actor";
import type { StoredSlackActor } from "@/records/slack-actor";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import type { IdentityUpsert } from "@/records/identity";
import { upsertIdentity } from "@/chat/identities/sql";
import type { JuniorSqlDatabase } from "@/db/db";
import type { Thread } from "../store";
import type { ThreadSource } from "@/records/thread-values";
import { juniorThreads, type juniorIdentities } from "@/db/schema";

type IdentityRow = typeof juniorIdentities.$inferSelect;

/*
 * TODO(dcramer): Remove after Threads store the Identity id instead of
 * StoredSlackActor.
 */
function actorFromStoredActor(
  actor: StoredSlackActor | undefined,
): Actor | undefined {
  if (actor?.slackUserId) {
    return {
      ...(actor.email ? { email: actor.email } : undefined),
      ...(actor.fullName ? { fullName: actor.fullName } : undefined),
      platform: "slack",
      teamId: actor.teamId ?? "",
      userId: actor.slackUserId,
      ...(actor.slackUserName ? { userName: actor.slackUserName } : undefined),
    };
  }
  if (!actor?.email) {
    return undefined;
  }
  return {
    email: actor.email,
    ...(actor.fullName ? { fullName: actor.fullName } : undefined),
    platform: "web",
    userId: actor.email,
  };
}

/*
 * TODO(dcramer): Remove after every ingress supplies its Actor. These rows use
 * one subject per Source (`scheduler`, `local-cli`, `event`). An Actor uses the
 * one system Identity instead, so the backfill must merge them.
 */
function systemIdentityFromSource(
  source: ThreadSource | undefined,
): IdentityUpsert | undefined {
  if (source === "scheduler") {
    return {
      kind: "system",
      provider: "junior",
      providerSubjectId: "scheduler",
      displayName: "Scheduler",
    };
  }
  if (source === "local") {
    return {
      kind: "system",
      provider: "junior",
      providerSubjectId: "local-cli",
      displayName: "Local CLI",
    };
  }
  if (source === "event") {
    return {
      kind: "system",
      provider: "junior",
      providerSubjectId: "event",
      displayName: "Event",
    };
  }
  return undefined;
}

export async function resolveThreadActorIdentityId(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  thread: Thread,
  storedRow?: { actorIdentityId: string | null },
): Promise<string | undefined> {
  const [stored] = storedRow
    ? [storedRow]
    : await executor
        .db()
        .select({ actorIdentityId: juniorThreads.actorIdentityId })
        .from(juniorThreads)
        .where(eq(juniorThreads.threadId, thread.threadId))
        .limit(1);
  if (stored?.actorIdentityId) {
    return stored.actorIdentityId;
  }
  const actor = actorFromStoredActor(thread.actor);
  if (actor) {
    return await resolveActorIdentityId(
      app,
      executor,
      actor,
      thread.updatedAtMs,
    );
  }
  const fallback = systemIdentityFromSource(thread.source);
  return fallback
    ? (await upsertIdentity(app, executor, fallback, thread.updatedAtMs)).id
    : undefined;
}

export function actorFromIdentityRow(
  identity: IdentityRow | null,
  userDisplayName: string | null,
): StoredSlackActor | undefined {
  if (!identity) {
    return undefined;
  }
  const fullName = userDisplayName?.trim()
    ? userDisplayName
    : identity.displayName;
  const email = identity.emailNormalized ?? identity.email ?? undefined;
  if (identity.provider === "slack") {
    return {
      ...(email ? { email } : undefined),
      ...(fullName ? { fullName } : undefined),
      platform: "slack",
      slackUserId: identity.providerSubjectId,
      ...(identity.handle ? { slackUserName: identity.handle } : undefined),
      ...(identity.providerTenantId
        ? { teamId: identity.providerTenantId }
        : undefined),
    };
  }
  if (identity.provider === "junior" && email) {
    return {
      email,
      ...(fullName ? { fullName } : undefined),
    };
  }
  return undefined;
}

export function mergeActor(
  current: StoredSlackActor | undefined,
  next: StoredSlackActor | undefined,
): StoredSlackActor | undefined {
  if (!current) {
    return next;
  }
  if (!next) {
    return current;
  }
  if (
    current.slackUserId &&
    next.slackUserId &&
    current.slackUserId !== next.slackUserId
  ) {
    return current;
  }
  return {
    ...current,
    ...((current.email ?? next.email)
      ? { email: current.email ?? next.email }
      : undefined),
    ...((current.fullName ?? next.fullName)
      ? { fullName: current.fullName ?? next.fullName }
      : undefined),
    ...((current.platform ?? next.platform)
      ? { platform: current.platform ?? next.platform }
      : undefined),
    ...((current.slackUserId ?? next.slackUserId)
      ? { slackUserId: current.slackUserId ?? next.slackUserId }
      : undefined),
    ...((current.slackUserName ?? next.slackUserName)
      ? { slackUserName: current.slackUserName ?? next.slackUserName }
      : undefined),
    ...((current.teamId ?? next.teamId)
      ? { teamId: current.teamId ?? next.teamId }
      : undefined),
  };
}
