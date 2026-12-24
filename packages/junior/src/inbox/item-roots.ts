import type { PluginsContext } from "@/chat/plugins/context";
import type { User } from "@sentry/junior-plugin-api";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { readThreadAccessFromSql } from "@/threads/access";
import { hasAssigneeRoles } from "@/inbox-items/access";
import { ownerThreadId, type InboxItem } from "@/inbox-items/store";
import type { JuniorDatabase } from "@/db/db";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";

type ItemRoot = { label: string; rootThreadId: string };

function kindLabel(kind: string | null): string {
  return kind ? `${kind[0]!.toUpperCase()}${kind.slice(1)}` : "Child agent";
}

export async function readItemRoots(
  db: JuniorDatabase,
  items: readonly Pick<InboxItem, "owner" | "ownerRootThreadId">[],
  viewer: User,
): Promise<Map<string, ItemRoot>> {
  const ids = [
    ...new Set(
      items.flatMap((item) => {
        const threadId = ownerThreadId(item);
        return !threadId ||
          item.ownerRootThreadId === null ||
          item.ownerRootThreadId === threadId
          ? []
          : [threadId];
      }),
    ),
  ];
  if (ids.length === 0) return new Map();
  const children = await db
    .select({
      bindingName: juniorAgentBindings.name,
      threadId: juniorThreads.threadId,
      kind: juniorThreads.kind,
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childThreadId, juniorThreads.threadId),
    )
    .where(
      and(
        inArray(juniorThreads.threadId, ids),
        isNotNull(juniorThreads.parentThreadId),
      ),
    );
  if (children.length === 0) return new Map();
  const childIds = children.map((child) => child.threadId);
  const access = await readThreadAccessFromSql(db, childIds, viewer);
  return new Map(
    children.flatMap((child) => {
      const childAccess = access.get(child.threadId);
      const rootThreadId = childAccess?.rootThreadId;
      if (!rootThreadId || !childAccess.canViewPrivateContent) return [];
      const label = child.title ?? child.bindingName ?? kindLabel(child.kind);
      return [[child.threadId, { label, rootThreadId }] as const];
    }),
  );
}

export async function readHiddenOwners(
  app: Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  items: readonly Pick<InboxItem, "owner" | "subject">[],
  viewer: User,
): Promise<Set<string>> {
  const ids = [
    ...new Set(
      items.flatMap((item) =>
        hasAssigneeRoles(app, item) ? (ownerThreadId(item) ?? []) : [],
      ),
    ),
  ];
  if (ids.length === 0) return new Set();
  const access = await readThreadAccessFromSql(db, ids, viewer);
  return new Set(ids.filter((id) => !access.get(id)?.canViewPrivateContent));
}
