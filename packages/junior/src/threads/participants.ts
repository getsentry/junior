import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  hasUserPhoto,
  identityAvatarUrl,
  type JoinedUserPhoto,
  userAvatarUrlsFromJoinedPhotos,
} from "@/chat/identities/avatar";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreadParticipants,
  juniorThreads,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import type { ActorIdentity } from "./schema/thread";

const userPhotos = alias(juniorIdentities, "user_photos");
const userPhotoJoin = and(
  eq(userPhotos.userId, juniorIdentities.userId),
  hasUserPhoto(userPhotos),
);

const identityColumns = {
  avatarUrl: juniorIdentities.avatarUrl,
  displayName: juniorIdentities.displayName,
  email: juniorIdentities.email,
  handle: juniorIdentities.handle,
  identityId: juniorIdentities.id,
  photo: {
    avatarUrl: userPhotos.avatarUrl,
    identityId: userPhotos.id,
    provider: userPhotos.provider,
    updatedAt: userPhotos.updatedAt,
  },
  provider: juniorIdentities.provider,
  providerSubjectId: juniorIdentities.providerSubjectId,
  userDisplayName: juniorUsers.displayName,
  userEmail: juniorUsers.primaryEmail,
  userId: juniorIdentities.userId,
};

type ParticipantIdentityRow = {
  avatarUrl: string | null;
  displayName: string | null;
  email: string | null;
  handle: string | null;
  identityId: string;
  photo: JoinedUserPhoto | null;
  provider: string;
  providerSubjectId: string;
  userDisplayName: string | null;
  userEmail: string | null;
  userId: string | null;
};

function participantIdentity(
  row: ParticipantIdentityRow,
  userAvatarUrls: ReadonlyMap<string, string>,
): ActorIdentity | undefined {
  const avatarUrl = identityAvatarUrl(row, userAvatarUrls);
  const fullName = row.userDisplayName?.trim() || row.displayName?.trim();
  const email = row.email?.trim() || row.userEmail?.trim();
  const slack = row.provider === "slack";
  const participant = {
    ...(avatarUrl ? { avatarUrl } : undefined),
    ...(email ? { email } : undefined),
    ...(fullName ? { fullName } : undefined),
    ...(slack && row.providerSubjectId
      ? { slackUserId: row.providerSubjectId }
      : undefined),
    ...(slack && row.handle ? { slackUserName: row.handle } : undefined),
  };
  return Object.keys(participant).length > 0 ? participant : undefined;
}

type ThreadParticipantRow = ParticipantIdentityRow & {
  conversationId: string;
};

function participantKey(row: { identityId: string; userId: string | null }) {
  return row.userId ? `user:${row.userId}` : `identity:${row.identityId}`;
}

async function readParticipantRows(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<ThreadParticipantRow[]> {
  const authors = db
    .select({
      conversationId: juniorThreadEvents.conversationId,
      actorIdentityId: juniorThreadEvents.actorIdentityId,
      seq: sql<number>`min(${juniorThreadEvents.seq})`
        .mapWith(Number)
        .as("first_seq"),
    })
    .from(juniorThreadEvents)
    .where(
      and(
        inArray(juniorThreadEvents.conversationId, [...conversationIds]),
        isNotNull(juniorThreadEvents.actorIdentityId),
      ),
    )
    .groupBy(
      juniorThreadEvents.conversationId,
      juniorThreadEvents.actorIdentityId,
    )
    .as("authors");
  const [rootRows, eventRows] = await Promise.all([
    db
      .select({
        conversationId: juniorThreads.conversationId,
        ...identityColumns,
      })
      .from(juniorThreads)
      .innerJoin(
        juniorIdentities,
        eq(juniorIdentities.id, juniorThreads.actorIdentityId),
      )
      .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
      .leftJoin(userPhotos, userPhotoJoin)
      .where(inArray(juniorThreads.conversationId, [...conversationIds])),
    db
      .select({
        conversationId: authors.conversationId,
        seq: authors.seq,
        ...identityColumns,
      })
      .from(authors)
      .innerJoin(
        juniorIdentities,
        eq(juniorIdentities.id, authors.actorIdentityId),
      )
      .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
      .leftJoin(userPhotos, userPhotoJoin)
      .innerJoin(
        juniorThreads,
        eq(juniorThreads.conversationId, authors.conversationId),
      )
      .innerJoin(
        juniorThreadParticipants,
        and(
          eq(juniorThreadParticipants.userId, juniorIdentities.userId),
          eq(
            juniorThreadParticipants.rootConversationId,
            sql`coalesce(${juniorThreads.rootConversationId}, ${juniorThreads.conversationId})`,
          ),
        ),
      )
      .where(inArray(juniorThreads.conversationId, [...conversationIds])),
  ]);
  return [
    ...rootRows,
    ...eventRows.sort((left, right) => left.seq - right.seq),
  ];
}

function groupParticipants(
  rows: readonly ThreadParticipantRow[],
): Map<string, Map<string, ActorIdentity>> {
  const userAvatarUrls = userAvatarUrlsFromJoinedPhotos(rows);
  const groups = new Map<string, Map<string, ActorIdentity>>();
  for (const row of rows) {
    const participant = participantIdentity(row, userAvatarUrls);
    if (!participant) continue;
    const group =
      groups.get(row.conversationId) ?? new Map<string, ActorIdentity>();
    const key = participantKey(row);
    if (!group.has(key)) group.set(key, participant);
    groups.set(row.conversationId, group);
  }
  return groups;
}

export async function readThreadParticipants(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<Map<string, ActorIdentity[]>> {
  if (conversationIds.length === 0) return new Map();
  const groups = groupParticipants(
    await readParticipantRows(db, conversationIds),
  );
  return new Map(
    [...groups].map(([conversationId, group]) => [
      conversationId,
      [...group.values()],
    ]),
  );
}

export async function readThreadAuthors(
  db: JuniorDatabase,
  conversationId: string,
): Promise<{
  authors: Record<string, ActorIdentity>;
  participants: ActorIdentity[];
}> {
  const rows = await readParticipantRows(db, [conversationId]);
  const userIds = [
    ...new Set(rows.flatMap((row) => (row.userId ? [row.userId] : []))),
  ];
  const groups = groupParticipants(rows);
  const userIdentities =
    userIds.length > 0
      ? await db
          .select({
            identityId: juniorIdentities.id,
            userId: juniorIdentities.userId,
          })
          .from(juniorIdentities)
          .where(inArray(juniorIdentities.userId, userIds))
      : [];
  const group = groups.get(conversationId) ?? new Map<string, ActorIdentity>();
  const authors: Record<string, ActorIdentity> = {};
  for (const row of [...rows, ...userIdentities]) {
    const participant = group.get(participantKey(row));
    if (participant) authors[row.identityId] = participant;
  }
  return { authors, participants: [...group.values()] };
}

export async function readIdentityActors(
  db: JuniorDatabase,
  identityIds: readonly string[],
): Promise<Map<string, ActorIdentity>> {
  if (identityIds.length === 0) return new Map();
  const rows = await db
    .select(identityColumns)
    .from(juniorIdentities)
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .leftJoin(userPhotos, userPhotoJoin)
    .where(inArray(juniorIdentities.id, [...identityIds]));
  const userAvatarUrls = userAvatarUrlsFromJoinedPhotos(rows);
  const actors = new Map<string, ActorIdentity>();
  for (const row of rows) {
    const actor = participantIdentity(row, userAvatarUrls);
    if (actor) actors.set(row.identityId, actor);
  }
  return actors;
}
