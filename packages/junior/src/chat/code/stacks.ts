import type { User } from "@sentry/junior-plugin-api";
import { eq, inArray, sql } from "drizzle-orm";
import { collectionRowTitle } from "@/threads/automation-title";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAutomationRuns,
  juniorAutomations,
  juniorThreads,
} from "@/db/schema";
import { readThreadAccessFromSql } from "@/threads/access";
import type { CodeChangeStack } from "@/chat/code/schema";

export async function readCodeChangeStacks(
  db: JuniorDatabase,
  changes: readonly { threadIds: readonly string[]; id: string }[],
  viewer: User | undefined,
): Promise<Map<string, CodeChangeStack>> {
  const linkedIds = [...new Set(changes.flatMap((change) => change.threadIds))];
  const createdAt = new Map(
    (linkedIds.length === 0
      ? []
      : await db
          .select({
            threadId: juniorThreads.threadId,
            createdAt: juniorThreads.createdAt,
          })
          .from(juniorThreads)
          .where(inArray(juniorThreads.threadId, linkedIds))
    ).map((row) => [row.threadId, row.createdAt.getTime()]),
  );
  const firstIds = new Map(
    changes.flatMap((change) => {
      const [first] = change.threadIds
        .filter((id) => createdAt.has(id))
        .sort(
          (a, b) => createdAt.get(a)! - createdAt.get(b)! || a.localeCompare(b),
        );
      return first ? [[change.id, first] as const] : [];
    }),
  );
  const access = await readThreadAccessFromSql(
    db,
    [...new Set(firstIds.values())],
    viewer,
  );
  const rootIds = [
    ...new Set(
      [...access.values()].flatMap((entry) =>
        entry.canViewPrivateContent && entry.rootThreadId
          ? [entry.rootThreadId]
          : [],
      ),
    ),
  ];
  const roots =
    rootIds.length === 0
      ? []
      : await db
          .select({
            automationId: juniorAutomations.id,
            automationKind: juniorAutomations.kind,
            automationTask: sql<unknown>`${juniorAutomations.record}->'task'`,
            automationTitle: juniorAutomations.title,
            threadId: juniorThreads.threadId,
            title: juniorThreads.title,
          })
          .from(juniorThreads)
          .leftJoin(
            juniorAutomationRuns,
            eq(juniorAutomationRuns.threadId, juniorThreads.threadId),
          )
          .leftJoin(
            juniorAutomations,
            eq(juniorAutomations.id, juniorAutomationRuns.automationId),
          )
          .where(inArray(juniorThreads.threadId, rootIds));
  const stackOfRoot = new Map(
    roots.map((root): [string, CodeChangeStack] => [
      root.threadId,
      root.automationId && root.automationKind
        ? {
            id: root.automationId,
            kind: "automation",
            title: collectionRowTitle({
              kind: root.automationKind,
              task: root.automationTask,
              title: root.automationTitle,
            }),
          }
        : {
            id: root.threadId,
            kind: "conversation",
            ...(root.title ? { title: root.title } : undefined),
          },
    ]),
  );
  const stacks = new Map<string, CodeChangeStack>();
  for (const [changeId, threadId] of firstIds) {
    const entry = access.get(threadId);
    const stack =
      entry?.canViewPrivateContent && entry.rootThreadId
        ? stackOfRoot.get(entry.rootThreadId)
        : undefined;
    if (stack) stacks.set(changeId, stack);
  }
  return stacks;
}
