import { and, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  hasUserPhoto,
  identityAvatarUrl,
  userAvatarUrlsFromJoinedPhotos,
} from "@/chat/identities/avatar";
import {
  labelSlackMentions,
  slackMentionedUserIds,
} from "@/chat/identities/slack-mention";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorIdentities, juniorUsers } from "@/db/schema";
import type { ActorIdentity } from "@/chat/identities/schema/actor-identity";

export type MentionSource = {
  tenantId?: string | undefined;
  texts: readonly (string | undefined)[];
  userIds?: readonly string[] | undefined;
};

function mentionedSlackUserIds(source: MentionSource): string[] {
  const ids = source.texts.flatMap((text) =>
    text ? slackMentionedUserIds(text) : [],
  );
  return [...new Set([...(source.userIds ?? []), ...ids])];
}

export async function resolveMentions(
  executor: JuniorSqlDatabase,
  sources: readonly MentionSource[],
): Promise<ActorIdentity[][]> {
  const idsBySource = sources.map(mentionedSlackUserIds);
  const idsByTenant = new Map<string | undefined, Set<string>>();
  for (const [index, source] of sources.entries()) {
    if (idsBySource[index]!.length === 0) continue;
    const ids = idsByTenant.get(source.tenantId) ?? new Set<string>();
    for (const id of idsBySource[index]!) ids.add(id);
    idsByTenant.set(source.tenantId, ids);
  }
  const peopleByTenant = new Map(
    await Promise.all(
      // oxlint-disable-next-line junior/bounded-fan-out -- One read per workspace.
      [...idsByTenant].map(
        async ([tenantId, ids]) =>
          [
            tenantId,
            await readMentionedPeople(executor, tenantId, [...ids]),
          ] as const,
      ),
    ),
  );
  return sources.map((source, index) => {
    const people = peopleByTenant.get(source.tenantId);
    return idsBySource[index]!.flatMap((id) => {
      const person = people?.get(id);
      return person ? [person] : [];
    });
  });
}

export async function labelMentions(
  executor: JuniorSqlDatabase,
  text: string,
): Promise<string> {
  const [people = []] = await resolveMentions(executor, [{ texts: [text] }]);
  const names = new Map<string, string>();
  for (const person of people) {
    const name = person.fullName ?? person.slackUserName;
    if (person.slackUserId && name) names.set(person.slackUserId, name);
  }
  return labelSlackMentions(text, names);
}

const userPhotos = alias(juniorIdentities, "mention_user_photos");

async function readMentionedPeople(
  executor: JuniorSqlDatabase,
  tenantId: string | undefined,
  userIds: string[],
): Promise<Map<string, ActorIdentity>> {
  const rows = await executor
    .db()
    .select({
      avatarUrl: juniorIdentities.avatarUrl,
      displayName: juniorIdentities.displayName,
      emailVerified: juniorIdentities.emailVerified,
      handle: juniorIdentities.handle,
      identityId: juniorIdentities.id,
      photo: {
        avatarUrl: userPhotos.avatarUrl,
        identityId: userPhotos.id,
        provider: userPhotos.provider,
        updatedAt: userPhotos.updatedAt,
      },
      providerSubjectId: juniorIdentities.providerSubjectId,
      userDisplayName: juniorUsers.displayName,
      userEmail: juniorUsers.primaryEmail,
      userId: juniorIdentities.userId,
    })
    .from(juniorIdentities)
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .leftJoin(
      userPhotos,
      and(
        eq(userPhotos.userId, juniorIdentities.userId),
        hasUserPhoto(userPhotos),
      ),
    )
    .where(
      and(
        eq(juniorIdentities.provider, "slack"),
        inArray(juniorIdentities.providerSubjectId, userIds),
        tenantId ? eq(juniorIdentities.providerTenantId, tenantId) : undefined,
      ),
    );

  const userAvatarUrls = userAvatarUrlsFromJoinedPhotos(rows);
  const people = new Map<string, ActorIdentity>();
  for (const row of rows) {
    if (people.has(row.providerSubjectId)) continue;
    const fullName = row.userDisplayName?.trim() || row.displayName?.trim();
    const email = row.emailVerified ? row.userEmail?.trim() : undefined;
    const avatarUrl = identityAvatarUrl(row, userAvatarUrls);
    people.set(row.providerSubjectId, {
      slackUserId: row.providerSubjectId,
      ...(avatarUrl ? { avatarUrl } : undefined),
      ...(fullName ? { fullName } : undefined),
      ...(row.handle ? { slackUserName: row.handle } : undefined),
      ...(email ? { email } : undefined),
    });
  }
  return people;
}
