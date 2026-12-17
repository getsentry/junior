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
  args: { requesterUserId: string | undefined; rootThreadIds: string[] },
): Promise<Map<string, RelatedParticipants>> {
  const byRoot = new Map<string, RelatedParticipants>();
  if (args.rootThreadIds.length === 0) return byRoot;
  const rows = await db
    .select({
      identityName: juniorIdentities.displayName,
      rootThreadId: juniorThreadParticipants.rootThreadId,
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
    .where(inArray(juniorThreadParticipants.rootThreadId, args.rootThreadIds))
    .orderBy(desc(juniorThreadParticipants.lastMessageAt));
  const grouped = new Map<string, Map<string, string | undefined>>();
  for (const row of rows) {
    const users =
      grouped.get(row.rootThreadId) ?? new Map<string, string | undefined>();
    grouped.set(row.rootThreadId, users);
    users.set(
      row.userId,
      users.get(row.userId) ??
        (row.userName?.trim() || row.identityName?.trim() || undefined),
    );
  }
  for (const [rootThreadId, users] of grouped) {
    const you = users.has(args.requesterUserId ?? "");
    const named = [...users].flatMap(([userId, name]) =>
      userId !== args.requesterUserId && name ? [name] : [],
    );
    const names = [...(you ? ["you"] : []), ...named].slice(0, MAX_NAMES);
    byRoot.set(rootThreadId, {
      names,
      others: users.size - names.length,
    });
  }
  return byRoot;
}
