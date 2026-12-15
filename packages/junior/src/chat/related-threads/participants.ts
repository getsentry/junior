import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadParticipants,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";

const MAX_NAMES = 10;

export interface RelatedParticipants {
  names: string[];
  others: number;
}

export async function listRelatedParticipants(
  db: JuniorDatabase,
  args: { requesterUserId: string | undefined; rootConversationIds: string[] },
): Promise<Map<string, RelatedParticipants>> {
  const byRoot = new Map<string, RelatedParticipants>();
  if (args.rootConversationIds.length === 0) return byRoot;
  const rows = await db
    .select({
      identityName: juniorIdentities.displayName,
      rootConversationId: juniorThreadParticipants.rootConversationId,
      userId: juniorThreadParticipants.userId,
      userName: juniorUsers.displayName,
    })
    .from(juniorThreadParticipants)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorThreadParticipants.userId))
    .leftJoin(
      juniorIdentities,
      and(
        eq(juniorIdentities.userId, juniorThreadParticipants.userId),
        isNotNull(juniorIdentities.displayName),
      ),
    )
    .where(
      inArray(
        juniorThreadParticipants.rootConversationId,
        args.rootConversationIds,
      ),
    )
    .orderBy(desc(juniorThreadParticipants.lastMessageAt));
  const grouped = new Map<string, Map<string, string | undefined>>();
  for (const row of rows) {
    const users =
      grouped.get(row.rootConversationId) ??
      new Map<string, string | undefined>();
    grouped.set(row.rootConversationId, users);
    users.set(
      row.userId,
      users.get(row.userId) ??
        (row.userName?.trim() || row.identityName?.trim() || undefined),
    );
  }
  for (const [rootConversationId, users] of grouped) {
    const you = users.has(args.requesterUserId ?? "");
    const named = [...users].flatMap(([userId, name]) =>
      userId !== args.requesterUserId && name ? [name] : [],
    );
    const names = [...(you ? ["you"] : []), ...named].slice(0, MAX_NAMES);
    byRoot.set(rootConversationId, {
      names,
      others: users.size - names.length,
    });
  }
  return byRoot;
}
