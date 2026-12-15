import {
  and,
  eq,
  gte,
  isNull,
  lte,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { JuniorDatabase } from "@/db/db";
import { juniorCodeChanges, juniorThreads } from "@/db/schema";
import { threadUsageCostExpr } from "./aggregate";

export interface OutcomeBucket {
  date: string;
  mergedCodeChangeCostUsd: number;
  mergedCodeChanges: number;
}

const changes = juniorCodeChanges;
const linked = alias(juniorThreads, "linked");
const tree = alias(juniorThreads, "outcome_tree");
const unnestedThreadId = sql<string>`unnest(${changes.conversationIds})`;
const linkedRoot = sql<string>`coalesce(${linked.rootConversationId}, ${linked.conversationId})`;

export interface WindowRoot {
  lastActivityAt: Date;
  rootId: string;
  treeConversations: number;
  treeCostUsd: number;
}

export function outcomeBuckets(reads: {
  merges: ReadonlyArray<WindowMerge>;
}): OutcomeBucket[] {
  const buckets = new Map<string, OutcomeBucket>();
  const bucketAt = (instant: Date) => {
    const date = instant.toISOString().slice(0, 13);
    let bucket = buckets.get(date);
    if (!bucket) {
      bucket = {
        date,
        mergedCodeChangeCostUsd: 0,
        mergedCodeChanges: 0,
      };
      buckets.set(date, bucket);
    }
    return bucket;
  };

  const changeCosts = new Map<string, { costUsd: number; mergedAt: Date }>();
  for (const merge of reads.merges) {
    const share = merge.treeCostUsd / merge.rootMerges;
    const change = changeCosts.get(merge.changeId);
    if (change) change.costUsd += share;
    else
      changeCosts.set(merge.changeId, {
        costUsd: share,
        mergedAt: merge.mergedAt,
      });
  }
  for (const change of changeCosts.values()) {
    const bucket = bucketAt(change.mergedAt);
    bucket.mergedCodeChanges += 1;
    bucket.mergedCodeChangeCostUsd += change.costUsd;
  }
  return [...buckets.values()];
}

export async function readWindowRoots(
  db: JuniorDatabase,
  options: { start: Date; end: Date },
): Promise<WindowRoot[]> {
  const roots = juniorThreads;
  const unreferencedRootCost = sql`CASE
    WHEN ${roots.rootConversationId} IS DISTINCT FROM ${roots.conversationId}
      THEN COALESCE(${threadUsageCostExpr(roots.usage)}, 0)
    ELSE 0
  END`;
  return await db
    .select({
      lastActivityAt: roots.lastActivityAt,
      rootId: roots.conversationId,
      treeConversations: sql<number>`count(${tree.conversationId})::integer`,
      treeCostUsd: sql<number>`(
        coalesce(sum(${threadUsageCostExpr(tree.usage)}), 0)
          + ${unreferencedRootCost}
      )::double precision`,
    })
    .from(roots)
    .leftJoin(tree, eq(tree.rootConversationId, roots.conversationId))
    .where(
      and(
        isNull(roots.parentConversationId),
        gte(roots.lastActivityAt, options.start),
        lte(roots.lastActivityAt, options.end),
      ),
    )
    .groupBy(roots.conversationId);
}

function treeCostUsd(db: JuniorDatabase, rootId: SQLWrapper) {
  const cost = db
    .select({
      costUsd: sql`coalesce(sum(${threadUsageCostExpr(tree.usage)}), 0)`,
    })
    .from(tree)
    .where(
      or(eq(tree.rootConversationId, rootId), eq(tree.conversationId, rootId)),
    );
  return sql<number>`(${cost})::double precision`;
}

type WindowMerge = Awaited<ReturnType<typeof readWindowMerges>>[number];

export async function readWindowMerges(
  db: JuniorDatabase,
  options: { start: Date; end: Date },
) {
  const mergedIds = db
    .select({
      changeId: changes.id,
      listedId: unnestedThreadId.as("listed_id"),
      mergedAt: changes.mergedAt,
    })
    .from(changes)
    .where(eq(changes.state, "merged"))
    .as("merged_ids");
  const mergedRoots = db
    .selectDistinct({
      changeId: mergedIds.changeId,
      mergedAt: mergedIds.mergedAt,
      rootId: linkedRoot.as("root_id"),
    })
    .from(mergedIds)
    .innerJoin(linked, eq(linked.conversationId, mergedIds.listedId))
    .as("merged_roots");
  const counted = db
    .select({
      changeId: mergedRoots.changeId,
      mergedAt: mergedRoots.mergedAt,
      rootId: mergedRoots.rootId,
      rootMerges:
        sql<number>`count(*) over (partition by ${mergedRoots.rootId})::integer`.as(
          "root_merges",
        ),
    })
    .from(mergedRoots)
    .as("counted_merges");
  const rows = await db
    .select({
      changeId: counted.changeId,
      mergedAt: counted.mergedAt,
      rootId: counted.rootId,
      rootMerges: counted.rootMerges,
      treeCostUsd: treeCostUsd(db, counted.rootId),
    })
    .from(counted)
    .where(
      and(
        gte(counted.mergedAt, options.start),
        lte(counted.mergedAt, options.end),
      ),
    );
  return rows.flatMap(({ mergedAt, rootId, ...merge }) =>
    mergedAt && rootId ? [{ ...merge, mergedAt, rootId }] : [],
  );
}
