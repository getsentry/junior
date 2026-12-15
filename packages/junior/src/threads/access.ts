import type { User } from "@sentry/junior-plugin-api";
import { eq, inArray } from "drizzle-orm";
import {
  canExposeThreadPayload,
  type ThreadPrivacy,
} from "@/chat/thread-privacy";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads, juniorDestinations } from "@/db/schema";
import { threadIdsWithParticipantUser } from "./membership";

export interface ThreadAccess {
  canViewPrivateContent: boolean;
  destinationId?: string;
  isParticipant: boolean;
  rootConversationId?: string | undefined;
  tenant?: ProviderTenant;
  visibility: ThreadPrivacy | null;
}

export interface ProviderTenant {
  provider: string;
  providerTenantId: string;
}

export async function readThreadAccessFromSql(
  db: JuniorDatabase,
  threadIds: readonly string[],
  viewer?: User,
): Promise<Map<string, ThreadAccess>> {
  const rows = await readThreadAccessRows(db, threadIds);
  const membershipThreadIds = new Set<string>();
  for (const row of rows) {
    membershipThreadIds.add(row.conversationId);
    if (row.rootConversationId) {
      membershipThreadIds.add(row.rootConversationId);
    }
  }
  const participantRootIds =
    viewer !== undefined
      ? await threadIdsWithParticipantUser(
          db,
          [...membershipThreadIds],
          viewer.id,
        )
      : new Set<string>();
  return threadAccessFromRows(rows, participantRootIds);
}

type ThreadAccessRow = Awaited<ReturnType<typeof readThreadAccessRows>>[number];

export async function readThreadAccessRows(
  db: JuniorDatabase,
  threadIds: readonly string[],
) {
  if (threadIds.length === 0) return [];
  return await db
    .select({
      conversationId: juniorThreads.conversationId,
      parentConversationId: juniorThreads.parentConversationId,
      rootConversationId: juniorThreads.rootConversationId,
      destinationId: juniorDestinations.id,
      visibility: juniorThreads.visibility,
      provider: juniorDestinations.provider,
      providerTenantId: juniorDestinations.providerTenantId,
    })
    .from(juniorThreads)
    .leftJoin(
      juniorDestinations,
      eq(juniorDestinations.id, juniorThreads.destinationId),
    )
    .where(inArray(juniorThreads.conversationId, [...threadIds]));
}

export function threadAccessFromRows(
  rows: readonly ThreadAccessRow[],
  participantRootIds: ReadonlySet<string>,
): Map<string, ThreadAccess> {
  return new Map(
    rows.map((row) => {
      const validRootThreadId =
        row.rootConversationId !== null &&
        (row.parentConversationId === null) ===
          (row.rootConversationId === row.conversationId)
          ? row.rootConversationId
          : undefined;
      const visibility =
        validRootThreadId === undefined ? null : row.visibility;
      const isParticipant =
        (row.parentConversationId === null &&
          participantRootIds.has(row.conversationId)) ||
        (validRootThreadId !== undefined &&
          participantRootIds.has(validRootThreadId));
      const canViewPrivateContent =
        isParticipant ||
        (validRootThreadId !== undefined &&
          canExposeThreadPayload({
            visibility: visibility ?? undefined,
          }));
      return [
        row.conversationId,
        {
          canViewPrivateContent,
          ...(validRootThreadId !== undefined && row.destinationId
            ? { destinationId: row.destinationId }
            : undefined),
          isParticipant,
          ...(validRootThreadId !== undefined
            ? { rootConversationId: validRootThreadId }
            : undefined),
          visibility,
          ...(validRootThreadId !== undefined &&
          row.provider !== null &&
          row.providerTenantId
            ? {
                tenant: {
                  provider: row.provider,
                  providerTenantId: row.providerTenantId,
                },
              }
            : undefined),
        },
      ];
    }),
  );
}

export function canAddThreadMessages(
  access: ThreadAccess | undefined,
): boolean {
  return Boolean(access?.isParticipant);
}

export function canInviteToThread(access: ThreadAccess | undefined): boolean {
  if (!access?.rootConversationId || !access.isParticipant) return false;
  return access.visibility === "public" || !isSlackBacked(access);
}

export function leaveEndsAccess(access: ThreadAccess | undefined): boolean {
  return Boolean(
    access?.rootConversationId &&
    access.visibility !== "public" &&
    access.isParticipant &&
    !isSlackBacked(access),
  );
}

function isSlackBacked(access: ThreadAccess): boolean {
  return access.tenant?.provider === "slack";
}

export function readableSlackTeamId(
  access: ThreadAccess | undefined,
): string | undefined {
  return access?.canViewPrivateContent && access.tenant?.provider === "slack"
    ? access.tenant.providerTenantId
    : undefined;
}

export type ThreadAccessReader = (
  threadIds: readonly string[],
) => Promise<Map<string, ThreadAccess>>;

export function createThreadAccessReader(
  db: JuniorDatabase,
  viewer?: User,
): ThreadAccessReader {
  const byId = new Map<string, Promise<ThreadAccess | undefined>>();
  return async (threadIds) => {
    const missing = [...new Set(threadIds)].filter((id) => !byId.has(id));
    if (missing.length > 0) {
      const read = readThreadAccessFromSql(db, missing, viewer);
      for (const id of missing) {
        byId.set(
          id,
          read.then((access) => access.get(id)),
        );
      }
    }
    const entries = await Promise.all(
      // oxlint-disable-next-line junior/bounded-fan-out -- It waits on the reads above and starts no query.
      threadIds.map(async (id) => [id, await byId.get(id)] as const),
    );
    return new Map(
      entries.flatMap(([id, access]) => (access ? [[id, access]] : [])),
    );
  };
}

export type ThreadReach = Pick<
  ThreadAccess,
  "destinationId" | "rootConversationId" | "visibility"
>;

export function canAccessThread(args: {
  requester: ThreadReach;
  target: ThreadReach;
}): boolean {
  const { requester, target } = args;
  if (
    requester.rootConversationId !== undefined &&
    requester.rootConversationId === target.rootConversationId
  ) {
    return true;
  }
  if (
    requester.destinationId !== undefined &&
    requester.destinationId === target.destinationId
  ) {
    return true;
  }
  return target.visibility === "public";
}

export async function canReadThread(
  db: JuniorDatabase,
  requesterThreadId: string,
  threadId: string,
): Promise<boolean> {
  const access = await readThreadAccessFromSql(db, [
    requesterThreadId,
    threadId,
  ]);
  const target = access.get(threadId);
  return (
    target !== undefined &&
    canAccessThread({
      requester: access.get(requesterThreadId) ?? { visibility: null },
      target,
    })
  );
}
