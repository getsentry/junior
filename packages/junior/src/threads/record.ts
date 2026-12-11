import { eq, inArray } from "drizzle-orm";
import type { Thread } from "@/threads/store";
import { threadKindFromRow } from "@/threads/sql/thread-row";
import { locationFromRow } from "@/threads/sql/location";
import { parseSessionSource } from "@/chat/source";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreads,
  juniorDestinations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import { rootSpaceIdSql } from "@/spaces/tree-space";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import { threadExecutionStatusSql } from "@/threads/sql/status";

/** The columns of one Conversation record, for `selectThreadRecords`. */
export const threadRecordColumns = () => ({
  conversation: juniorThreads,
  executionStatus: threadExecutionStatusSql(juniorThreads),
  status: threadStatusColumn(juniorThreads),
  location: juniorDestinations,
  identityDisplayName: juniorIdentities.displayName,
  identityEmail: juniorIdentities.email,
  identityHandle: juniorIdentities.handle,
  identityProvider: juniorIdentities.provider,
  identitySubjectId: juniorIdentities.providerSubjectId,
  identityTenantId: juniorIdentities.providerTenantId,
  userDisplayName: juniorUsers.displayName,
  spaceId: rootSpaceIdSql(juniorThreads),
});

/** Left-join conditions from a Conversation to its record tables. */
export const threadRecordJoins = {
  location: eq(juniorDestinations.id, juniorThreads.destinationId),
  identity: eq(juniorIdentities.id, juniorThreads.actorIdentityId),
  user: eq(juniorUsers.id, juniorIdentities.userId),
};

/**
 * Select Conversation rows with their Location and Actor names. Callers add
 * the filter, order, and limit.
 */
export function selectThreadRecords(db: JuniorDatabase) {
  return db
    .select(threadRecordColumns())
    .from(juniorThreads)
    .leftJoin(juniorDestinations, threadRecordJoins.location)
    .leftJoin(juniorIdentities, threadRecordJoins.identity)
    .leftJoin(juniorUsers, threadRecordJoins.user);
}

/** One row from `selectThreadRecords`. */
export type ThreadRecordRow = Awaited<
  ReturnType<ReturnType<typeof selectThreadRecords>["where"]>
>[number];

/** Decode a conversation row with the linked user name and identity-scoped provider fields. */
export function threadFromRecordRow(row: ThreadRecordRow): Thread {
  const value = row.conversation;
  // TODO(dcramer): Remove this source_json decode after locationFromRow drops
  // its legacy SessionSource fallback.
  const legacySessionSource =
    value.sessionSource === null
      ? undefined
      : parseSessionSource(value.sessionSource);
  if (value.sessionSource !== null && !legacySessionSource) {
    throw new Error("Conversation legacy source_json is invalid");
  }
  const actorFullName = row.userDisplayName?.trim()
    ? row.userDisplayName
    : row.identityDisplayName;
  const actor =
    row.identityProvider === "slack"
      ? {
          platform: "slack" as const,
          ...(row.identityEmail ? { email: row.identityEmail } : undefined),
          ...(actorFullName ? { fullName: actorFullName } : undefined),
          ...(row.identitySubjectId
            ? { slackUserId: row.identitySubjectId }
            : undefined),
          ...(row.identityHandle
            ? { slackUserName: row.identityHandle }
            : undefined),
          ...(row.identityTenantId
            ? { teamId: row.identityTenantId }
            : undefined),
        }
      : undefined;
  const location = locationFromRow(
    value.location,
    row.location,
    legacySessionSource,
  );
  return {
    schemaVersion: 1,
    conversationId: value.conversationId,
    createdAtMs: value.createdAt.getTime(),
    kind: threadKindFromRow(value),
    lastActivityAtMs: value.lastActivityAt.getTime(),
    updatedAtMs: value.updatedAt.getTime(),
    execution: {
      status: row.executionStatus,
      ...(value.runId ? { runId: value.runId } : undefined),
      ...(value.executionUpdatedAt
        ? { updatedAtMs: value.executionUpdatedAt.getTime() }
        : undefined),
    },
    ...(value.parentConversationId
      ? { parentConversationId: value.parentConversationId }
      : undefined),
    ...(row.spaceId ? { spaceId: row.spaceId } : undefined),
    ...(value.archivedAt
      ? { archivedAtMs: value.archivedAt.getTime() }
      : undefined),
    ...(actor ? { actor } : undefined),
    ...(location ? { location } : undefined),
    ...(value.channelName ? { channelName: value.channelName } : undefined),
    ...(value.source ? { source: value.source } : undefined),
    ...(value.title ? { title: value.title } : undefined),
    ...(value.summary ? { summary: value.summary } : undefined),
    ...(value.transcriptPurgedAt
      ? { transcriptPurgedAtMs: value.transcriptPurgedAt.getTime() }
      : undefined),
    ...(value.stoppedAt
      ? { stoppedAtMs: value.stoppedAt.getTime() }
      : undefined),
    ...(value.deliveryPausedAt
      ? { deliveryPausedAtMs: value.deliveryPausedAt.getTime() }
      : undefined),
  };
}

/** One Conversation with the stored totals that its detail shows. */
export type ThreadRecord = {
  conversation: Thread;
  durationMs: number;
  locationId?: string;
  status: ThreadRecordRow["status"];
  usage: ThreadRecordRow["conversation"]["usage"];
  rootConversationId: string | null;
};

/** Decode one `selectThreadRecords` row into a Conversation record. */
export function threadRecordFromRow(row: ThreadRecordRow): ThreadRecord {
  return {
    conversation: threadFromRecordRow(row),
    durationMs: row.conversation.durationMs,
    ...(row.location?.visibility === "public"
      ? { locationId: row.location.id }
      : undefined),
    status: row.status,
    usage: row.conversation.usage,
    rootConversationId: row.conversation.rootConversationId,
  };
}

/** Read one normalized conversation record directly from its SQL row. */
export async function readThreadRecordFromSql(
  db: JuniorDatabase,
  conversationId: string,
): Promise<ThreadRecord | undefined> {
  return (await readThreadRecordsFromSql(db, [conversationId])).get(
    conversationId,
  );
}

/** Read the records of many Conversations in one statement, by id. */
export async function readThreadRecordsFromSql(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<Map<string, ThreadRecord>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await selectThreadRecords(db).where(
    inArray(juniorThreads.conversationId, [...conversationIds]),
  );
  return new Map(
    rows.map((row) => [
      row.conversation.conversationId,
      threadRecordFromRow(row),
    ]),
  );
}
