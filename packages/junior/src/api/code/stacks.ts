import type { User } from "@sentry/junior-plugin-api";
import { eq, inArray, sql } from "drizzle-orm";
import { collectionRowTitle } from "@/automations/read";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAutomationRuns,
  juniorAutomations,
  juniorThreads,
} from "@/db/schema";
import { readThreadAccessFromSql } from "@/threads/access";
import type { CodeChangeStack } from "../schema/code";

/**
 * Read the stack of each code change: the Automation that ran its first
 * Conversation's root, or else that root. The first Conversation is the
 * earliest created one, since `conversation_ids` is sorted by id. A change
 * whose root the viewer may not read has no stack, so its title stays
 * hidden.
 */
export async function readCodeChangeStacks(
  db: JuniorDatabase,
  changes: readonly { conversationIds: readonly string[]; id: string }[],
  viewer: User | undefined,
): Promise<Map<string, CodeChangeStack>> {
  const linkedIds = [
    ...new Set(changes.flatMap((change) => change.conversationIds)),
  ];
  const createdAt = new Map(
    (linkedIds.length === 0
      ? []
      : await db
          .select({
            conversationId: juniorThreads.conversationId,
            createdAt: juniorThreads.createdAt,
          })
          .from(juniorThreads)
          .where(inArray(juniorThreads.conversationId, linkedIds))
    ).map((row) => [row.conversationId, row.createdAt.getTime()]),
  );
  const firstIds = new Map(
    changes.flatMap((change) => {
      const [first] = change.conversationIds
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
        entry.canViewPrivateContent && entry.rootConversationId
          ? [entry.rootConversationId]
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
            conversationId: juniorThreads.conversationId,
            title: juniorThreads.title,
          })
          .from(juniorThreads)
          .leftJoin(
            juniorAutomationRuns,
            eq(
              juniorAutomationRuns.conversationId,
              juniorThreads.conversationId,
            ),
          )
          .leftJoin(
            juniorAutomations,
            eq(juniorAutomations.id, juniorAutomationRuns.automationId),
          )
          .where(inArray(juniorThreads.conversationId, rootIds));
  const stackOfRoot = new Map(
    roots.map((root): [string, CodeChangeStack] => [
      root.conversationId,
      root.automationId && root.automationKind
        ? {
            id: root.automationId,
            kind: "automation",
            // Named as the Automations list names it.
            title: collectionRowTitle({
              kind: root.automationKind,
              task: root.automationTask,
              title: root.automationTitle,
            }),
          }
        : {
            id: root.conversationId,
            kind: "conversation",
            ...(root.title ? { title: root.title } : undefined),
          },
    ]),
  );
  const stacks = new Map<string, CodeChangeStack>();
  for (const [changeId, conversationId] of firstIds) {
    const entry = access.get(conversationId);
    const stack =
      entry?.canViewPrivateContent && entry.rootConversationId
        ? stackOfRoot.get(entry.rootConversationId)
        : undefined;
    if (stack) stacks.set(changeId, stack);
  }
  return stacks;
}
