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
  /**
   * Destination of the tree, such as one Slack channel. Missing when the
   * stored tree is invalid or it has no Destination.
   */
  destinationId?: string;
  /** Whether the viewer is a Participant of the root. */
  isParticipant: boolean;
  /** Root of the Conversation tree. Missing when the stored tree is invalid. */
  rootConversationId?: string | undefined;
  /** Provider tenant of the tree's Destination, such as a Slack workspace. */
  tenant?: ProviderTenant;
  /** Visibility of the root. Null is private. */
  visibility: ThreadPrivacy | null;
}

/** A provider tenant, such as one Slack workspace. */
export interface ProviderTenant {
  provider: string;
  providerTenantId: string;
}

/** Resolve viewer access for a bounded set of persisted conversations. */
export async function readThreadAccessFromSql(
  db: JuniorDatabase,
  conversationIds: readonly string[],
  viewer?: User,
): Promise<Map<string, ThreadAccess>> {
  const rows = await readThreadAccessRows(db, conversationIds);
  const membershipConversationIds = new Set<string>();
  for (const row of rows) {
    membershipConversationIds.add(row.conversationId);
    if (row.rootConversationId) {
      membershipConversationIds.add(row.rootConversationId);
    }
  }
  const participantRootIds =
    viewer !== undefined
      ? await threadIdsWithParticipantUser(
          db,
          [...membershipConversationIds],
          viewer.id,
        )
      : new Set<string>();
  return threadAccessFromRows(rows, participantRootIds);
}

/** The stored tree, visibility, and Destination that access reads. */
type ThreadAccessRow = Awaited<ReturnType<typeof readThreadAccessRows>>[number];

/**
 * Read the stored tree, visibility, and Destination of each conversation.
 * Every row stores its root's, so no read goes through the root. A caller
 * that reads the viewer's participant rows itself passes these rows to
 * `threadAccessFromRows`.
 */
export async function readThreadAccessRows(
  db: JuniorDatabase,
  conversationIds: readonly string[],
) {
  if (conversationIds.length === 0) return [];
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
    .where(inArray(juniorThreads.conversationId, [...conversationIds]));
}

/**
 * Resolve access from `readThreadAccessRows`. `participantRootIds`
 * holds the viewer's participant roots among the conversations and their
 * stored roots. It is empty without a viewer.
 */
export function threadAccessFromRows(
  rows: readonly ThreadAccessRow[],
  participantRootIds: ReadonlySet<string>,
): Map<string, ThreadAccess> {
  return new Map(
    rows.map((row) => {
      // A root stores itself as its root, and a child stores another row.
      const validRootConversationId =
        row.rootConversationId !== null &&
        (row.parentConversationId === null) ===
          (row.rootConversationId === row.conversationId)
          ? row.rootConversationId
          : undefined;
      const visibility =
        validRootConversationId === undefined ? null : row.visibility;
      // Participant rows belong to roots, so a row with a parent never
      // matches its own id. That keeps a forged cycle from granting access.
      // A Space's members are the Participants of its root, the root of
      // every Conversation in it, so this covers Spaces too.
      const isParticipant =
        (row.parentConversationId === null &&
          participantRootIds.has(row.conversationId)) ||
        (validRootConversationId !== undefined &&
          participantRootIds.has(validRootConversationId));
      const canViewPrivateContent =
        isParticipant ||
        (validRootConversationId !== undefined &&
          canExposeThreadPayload({
            visibility: visibility ?? undefined,
          }));
      return [
        row.conversationId,
        {
          canViewPrivateContent,
          ...(validRootConversationId !== undefined && row.destinationId
            ? { destinationId: row.destinationId }
            : undefined),
          isParticipant,
          ...(validRootConversationId !== undefined
            ? { rootConversationId: validRootConversationId }
            : undefined),
          visibility,
          ...(validRootConversationId !== undefined &&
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

/**
 * Whether the viewer may add a Message to a Conversation. Only its
 * Participants act on a Conversation. A person who can read a public root
 * Joins it first.
 */
export function canAddThreadMessages(
  access: ThreadAccess | undefined,
): boolean {
  return Boolean(access?.isParticipant);
}

/**
 * Whether the viewer may add a person to a Conversation's Participants. Only
 * a Participant may. In a public one it grants no access. In a private one
 * it shares the Conversation, except that a Slack-backed private
 * Conversation follows its Slack channel, so it takes no Invites.
 */
export function canInviteToThread(access: ThreadAccess | undefined): boolean {
  if (!access?.rootConversationId || !access.isParticipant) return false;
  return access.visibility === "public" || !isSlackBacked(access);
}

/**
 * Whether Leave ends the viewer's access: it removes their own Participant
 * row. Only a private Conversation with an explicit Participant list has
 * one. Elsewhere Leave only takes it out of their feed, because the
 * Conversation is public, or a Slack channel decides who reads it.
 */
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

/**
 * The Slack workspace of a Conversation that the viewer can read. A mention
 * in it must name a Slack user of that workspace.
 */
export function readableSlackTeamId(
  access: ThreadAccess | undefined,
): string | undefined {
  return access?.canViewPrivateContent && access.tenant?.provider === "slack"
    ? access.tenant.providerTenantId
    : undefined;
}

/** Read viewer access for a bounded set of Conversations. */
export type ThreadAccessReader = (
  conversationIds: readonly string[],
) => Promise<Map<string, ThreadAccess>>;

/**
 * Read access for one request. Each id is read at most once, so the parts of
 * one response that need the same Conversation share a query.
 */
export function createThreadAccessReader(
  db: JuniorDatabase,
  viewer?: User,
): ThreadAccessReader {
  const byId = new Map<string, Promise<ThreadAccess | undefined>>();
  return async (conversationIds) => {
    const missing = [...new Set(conversationIds)].filter((id) => !byId.has(id));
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
      conversationIds.map(async (id) => [id, await byId.get(id)] as const),
    );
    return new Map(
      entries.flatMap(([id, access]) => (access ? [[id, access]] : [])),
    );
  };
}

/** The fields of a Conversation that decide access from another one. */
export type ThreadReach = Pick<
  ThreadAccess,
  "destinationId" | "rootConversationId" | "visibility"
>;

/**
 * Apply `policies/conversation-access.md`: whether work in the `requester`
 * Conversation may read or find the data of the `target` Conversation. The
 * person of the Turn does not change the result. A public Conversation is
 * reachable from any Conversation, on any surface and in any provider tenant.
 * A private Conversation is reachable only from its own tree and from
 * Conversations with the same audience: the same Destination. A Space's root
 * is the root of all of its work, so the tree covers the whole Space.
 */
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
  // Conversations share a Destination only when they have the same
  // audience. No provider check belongs here.
  if (
    requester.destinationId !== undefined &&
    requester.destinationId === target.destinationId
  ) {
    return true;
  }
  // Missing or unknown visibility is private.
  return target.visibility === "public";
}

/**
 * Whether work in `requesterConversationId` may read `conversationId`, by
 * `canAccessThread`. A missing target is not readable. A requester that
 * is not stored yet reaches only public targets.
 */
export async function canReadThread(
  db: JuniorDatabase,
  requesterConversationId: string,
  conversationId: string,
): Promise<boolean> {
  const access = await readThreadAccessFromSql(db, [
    requesterConversationId,
    conversationId,
  ]);
  const target = access.get(conversationId);
  return (
    target !== undefined &&
    canAccessThread({
      requester: access.get(requesterConversationId) ?? { visibility: null },
      target,
    })
  );
}
