import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { threadSubtree, threadSubtreeColumns } from "@/threads/sql/subtree";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import * as z from "zod";
import {
  threadLastProgressAtSql,
  threadLastTurnOutcomeSql,
} from "@/threads/sql/status";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import type { StoredThreadStatus } from "@/records/thread-values";
import { TURN_OUTCOME_STATUSES } from "@/threads/turn-update";
import { hasOpenWorkSql } from "@/core/turn/inbox";
import {
  juniorAgentBindings,
  juniorThreadEvents,
  juniorThreads,
} from "@/db/schema";
import type { ChildAgentResult } from "@/threads/schema/child-agents";

export const CHILD_AGENT_KINDS = ["thread", "task"] as const;
export type ChildAgentKind = (typeof CHILD_AGENT_KINDS)[number];

const childAgentKindSchema = z.enum(CHILD_AGENT_KINDS);

export type ChildAgent = {
  agentName?: string;
  archivedAtMs?: number;
  childThreadId: string;
  kind: ChildAgentKind;
  lastResult?: ChildAgentResult;
  running: boolean;
  status: StoredThreadStatus;
  title?: string;
  updatedAtMs: number;
  workingSinceMs?: number;
};

export type ChildAgentSender = {
  agentName?: string;
  childThreadId: string;
  parentThreadId: string;
  parentIsRoot?: true;
  title?: string;
};

const CHILD_AGENT_LIST_LIMIT = 200;

export async function listChildAgents(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  parentThreadId: string,
): Promise<ChildAgent[]> {
  const db = app.sql.db();
  const rows = await db
    .select({
      agentName: juniorAgentBindings.name,
      archivedAt: juniorThreads.archivedAt,
      threadId: juniorThreads.threadId,
      coreWork: hasOpenWorkSql(juniorThreads.threadId),
      workingSince: turnStartedAtSql(juniorThreads.threadId),
      lastProgressAt: threadLastProgressAtSql(juniorThreads),
      kind: juniorThreads.kind,
      lastTurnOutcome: threadLastTurnOutcomeSql(juniorThreads),
      status: threadStatusColumn(juniorThreads),
      stoppedAt: juniorThreads.stoppedAt,
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childThreadId, juniorThreads.threadId),
    )
    .where(
      and(
        eq(juniorThreads.parentThreadId, parentThreadId),
        isNotNull(juniorThreads.agentConfig),
      ),
    )
    .orderBy(desc(threadLastProgressAtSql(juniorThreads)))
    .limit(CHILD_AGENT_LIST_LIMIT);
  const children = rows.map((row): ChildAgent => {
    const kind = childAgentKindSchema.parse(row.kind);
    const running = !row.stoppedAt && row.coreWork;
    const outcome = row.lastTurnOutcome;
    const lastResult =
      outcome === "failed"
        ? "failed"
        : outcome
          ? TURN_OUTCOME_STATUSES[outcome]
          : undefined;
    return {
      ...(row.agentName ? { agentName: row.agentName } : undefined),
      ...(row.archivedAt
        ? { archivedAtMs: row.archivedAt.getTime() }
        : undefined),
      childThreadId: row.threadId,
      kind,
      ...(lastResult ? { lastResult } : undefined),
      running,
      status: row.status,
      ...(row.title ? { title: row.title } : undefined),
      updatedAtMs: row.lastProgressAt.getTime(),
      ...(row.status === "working" && row.workingSince
        ? { workingSinceMs: row.workingSince.getTime() }
        : undefined),
    };
  });
  return children.sort((left, right) => right.updatedAtMs - left.updatedAtMs);
}

function turnStartedAtSql(threadId: AnyPgColumn) {
  const events = juniorThreadEvents;
  return sql<Date | null>`(select case when ${events.type} = 'turn_started' then ${events.createdAt} end
    from ${events}
    where ${and(
      eq(events.threadId, threadId),
      inArray(events.type, ["turn_started", "turn_completed", "turn_failed"]),
    )}
    order by ${events.seq} desc limit 1)`.mapWith(events.createdAt);
}

export async function listOpenChildAgents(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  parentThreadId: string,
): Promise<string[]> {
  return (await listChildAgents(app, parentThreadId))
    .filter((child) => child.running)
    .map((child) => child.childThreadId);
}

export type DescendantAgent = {
  threadId: string;
  name?: string;
};

export async function listDescendantAgents(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<DescendantAgent[]> {
  const rows = await app.sql
    .db()
    .select({
      threadId: juniorThreads.threadId,
      name: juniorAgentBindings.name,
    })
    .from(juniorThreads)
    .innerJoin(
      threadSubtree([threadId]),
      eq(threadSubtreeColumns.threadId, juniorThreads.threadId),
    )
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childThreadId, juniorThreads.threadId),
    )
    .where(ne(juniorThreads.threadId, threadId))
    .orderBy(juniorThreads.threadId);
  return rows.map((row) => ({
    threadId: row.threadId,
    ...(row.name ? { name: row.name } : undefined),
  }));
}

export type ParentAgent = {
  threadId: string;
  status: StoredThreadStatus;
  updatedAtMs: number;
};

export async function listAgentRelatives(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  input: {
    threadId: string;
    parentThreadId?: string | undefined;
  },
): Promise<{
  children: ChildAgent[];
  parent?: ParentAgent;
  self?: ChildAgent;
  siblings: ChildAgent[];
}> {
  const { threadId, parentThreadId } = input;
  const [children, family, parent] = await Promise.all([
    listChildAgents(app, threadId),
    parentThreadId ? listChildAgents(app, parentThreadId) : [],
    parentThreadId ? readParentAgent(app, parentThreadId) : undefined,
  ]);
  const self = family.find((agent) => agent.childThreadId === threadId);
  return {
    children,
    ...(parent ? { parent } : undefined),
    ...(self ? { self } : undefined),
    siblings: family.filter((agent) => agent.childThreadId !== threadId),
  };
}

async function readParentAgent(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<ParentAgent | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      lastProgressAt: threadLastProgressAtSql(juniorThreads),
      status: threadStatusColumn(juniorThreads),
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return (
    row && {
      threadId,
      status: row.status,
      updatedAtMs: row.lastProgressAt.getTime(),
    }
  );
}

const parent = alias(juniorThreads, "parent");

export async function readChildThreadSender(
  app: Pick<BaseContext, "sql">,
  childThreadId: string,
): Promise<ChildAgentSender | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      agentName: juniorAgentBindings.name,
      parentThreadId: parent.threadId,
      grandparentThreadId: parent.parentThreadId,
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .innerJoin(parent, eq(parent.threadId, juniorThreads.parentThreadId))
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childThreadId, juniorThreads.threadId),
    )
    .where(eq(juniorThreads.threadId, childThreadId));
  return row
    ? {
        ...(row.agentName ? { agentName: row.agentName } : undefined),
        childThreadId,
        parentThreadId: row.parentThreadId,
        ...(row.grandparentThreadId ? undefined : { parentIsRoot: true }),
        ...(row.title ? { title: row.title } : undefined),
      }
    : undefined;
}
