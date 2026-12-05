import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  hasUserPhoto,
  userAvatarUrlsFromIdentities,
} from "@/chat/identities/avatar";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorIdentities,
  juniorInboxItemAssignees,
  juniorInboxItems,
  juniorQuestions,
  juniorUsers,
} from "@/db/schema";
import { INBOX_SUBJECT_KINDS } from "./subjects";
import type { InboxItemAssignee } from "./store";

const userPhotos = alias(juniorIdentities, "inbox_item_user_photos");

/** Read Users by id, with the avatar from their photo Identities. */
export async function readItemUsers(
  db: JuniorDatabase,
  userIds: readonly string[],
): Promise<Map<string, InboxItemAssignee>> {
  if (userIds.length === 0) return new Map();
  return await readUsers(db, inArray(juniorUsers.id, [...new Set(userIds)]));
}

/**
 * Read the Users that one Inbox item names: its assignees, who closed it,
 * and who answered its question. It reads the ids from the item's rows
 * itself, so it runs beside the read of those rows.
 */
export async function readUsersOfItem(
  db: JuniorDatabase,
  itemId: string,
): Promise<Map<string, InboxItemAssignee>> {
  const item = eq(juniorInboxItems.id, itemId);
  return await readUsers(
    db,
    or(
      inArray(
        juniorUsers.id,
        db
          .select({ id: juniorInboxItemAssignees.userId })
          .from(juniorInboxItemAssignees)
          .where(eq(juniorInboxItemAssignees.itemId, itemId)),
      ),
      inArray(
        juniorUsers.id,
        db
          .select({ id: juniorInboxItems.closedByUserId })
          .from(juniorInboxItems)
          .where(item),
      ),
      inArray(
        juniorUsers.id,
        db
          .select({ id: juniorQuestions.answeredByUserId })
          .from(juniorQuestions)
          .innerJoin(
            juniorInboxItems,
            and(
              eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.question),
              eq(juniorInboxItems.subjectId, juniorQuestions.id),
            ),
          )
          .where(item),
      ),
    )!,
  );
}

async function readUsers(
  db: JuniorDatabase,
  where: SQL,
): Promise<Map<string, InboxItemAssignee>> {
  // One read returns each User with their photo Identities.
  const rows = await db
    .select({
      displayName: juniorUsers.displayName,
      email: juniorUsers.primaryEmail,
      photo: {
        avatarUrl: userPhotos.avatarUrl,
        identityId: userPhotos.id,
        provider: userPhotos.provider,
        updatedAt: userPhotos.updatedAt,
      },
      userId: juniorUsers.id,
    })
    .from(juniorUsers)
    .leftJoin(
      userPhotos,
      and(eq(userPhotos.userId, juniorUsers.id), hasUserPhoto(userPhotos)),
    )
    .where(where);
  const avatars = userAvatarUrlsFromIdentities(
    rows.flatMap(({ photo, userId }) =>
      photo?.identityId && photo.provider && photo.updatedAt
        ? [{ ...photo, identityId: photo.identityId, userId }]
        : [],
    ),
  );
  const users = new Map<string, InboxItemAssignee>();
  for (const row of rows) {
    if (users.has(row.userId)) continue;
    const avatarUrl = avatars.get(row.userId);
    users.set(row.userId, {
      email: row.email,
      userId: row.userId,
      ...(avatarUrl ? { avatarUrl } : undefined),
      ...(row.displayName ? { displayName: row.displayName } : undefined),
    });
  }
  return users;
}
