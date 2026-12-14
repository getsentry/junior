import type { AppContext } from "@/app/context-types";
import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import { mapBounded } from "@/fan-out";
import { threadSubtree, threadSubtreeColumns } from "@/threads/sql/subtree";
import * as z from "zod";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import { threadLastTurnOutcomeSql } from "@/threads/sql/status";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import {
  threadStatusColumn,
  type StoredThreadStatus,
} from "@/threads/sql/stored-status";
import { TURN_OUTCOME_STATUSES } from "@/threads/turn-update";
import { hasOpenWorkSql } from "@/core/turn/inbox";
import { listPendingThreadSenders } from "@/delivery/thread-pending";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";
import { listActiveMailboxTurnIds } from "@/chat/task-execution/mailbox-turn";
import {
  getThreadWorkStates,
  type InboundMessage,
} from "@/chat/task-execution/store";
import type { ChildMessage } from "./child-message";
import {
  isDroppedChildInput,
  readChildInputDropFacts,
  type ChildInputDropFacts,
} from "./child-input";
import type { ChildAgent } from "./types";

const childThreadKindSchema = z.enum(["thread", "task"]);

const CHILD_AGENT_LIST_LIMIT = 200;

export async function listChildAgents(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  parentConversationId: string,
): Promise<ChildAgent[]> {
  const db = app.sql.db();
  const rows = await db
    .select({
      agentName: juniorAgentBindings.name,
      archivedAt: juniorThreads.archivedAt,
      conversationId: juniorThreads.conversationId,
      coreWork: hasOpenWorkSql(juniorThreads.conversationId),
      executionUpdatedAt: juniorThreads.executionUpdatedAt,
      kind: juniorThreads.kind,
      lastTurnOutcome: threadLastTurnOutcomeSql(juniorThreads),
      status: threadStatusColumn(juniorThreads),
      stoppedAt: juniorThreads.stoppedAt,
      title: juniorThreads.title,
      updatedAt: juniorThreads.updatedAt,
    })
    .from(juniorThreads)
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childConversationId, juniorThreads.conversationId),
    )
    .where(
      and(
        eq(juniorThreads.parentConversationId, parentConversationId),
        isNotNull(juniorThreads.agentConfig),
      ),
    )
    .orderBy(
      desc(
        sql`coalesce(${juniorThreads.executionUpdatedAt}, ${juniorThreads.updatedAt})`,
      ),
    )
    .limit(CHILD_AGENT_LIST_LIMIT);
  const ids = rows.map((row) => row.conversationId);
  const [workStates, mailboxTurnIds] = await Promise.all([
    getThreadWorkStates(app, ids),
    listActiveMailboxTurnIds(app, ids),
  ]);
  const pendingInput = (conversationId: string) =>
    workStates.get(conversationId)?.execution.pendingMessages ?? [];
  const dropFacts = await readChildInputDropFacts(
    app,
    rows.flatMap((row) =>
      row.stoppedAt ? [] : pendingInput(row.conversationId),
    ),
  );
  const children = rows.map((row): ChildAgent => {
    const kind = childThreadKindSchema.parse(row.kind);
    const running =
      !row.stoppedAt &&
      (row.coreWork ||
        runsOnThreadLoop(
          pendingInput(row.conversationId),
          mailboxTurnIds.get(row.conversationId) ?? [],
          dropFacts,
        ));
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
      childConversationId: row.conversationId,
      kind,
      ...(lastResult ? { lastResult } : undefined),
      running,
      status: row.status,
      ...(row.title ? { title: row.title } : undefined),
      updatedAtMs: (row.executionUpdatedAt ?? row.updatedAt).getTime(),
    };
  });
  return children.sort((left, right) => right.updatedAtMs - left.updatedAtMs);
}

export async function listOpenChildAgents(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  parentConversationId: string,
): Promise<string[]> {
  return (await listChildAgents(app, parentConversationId))
    .filter((child) => child.running)
    .map((child) => child.childConversationId);
}

function runsOnThreadLoop(
  pending: readonly InboundMessage[],
  mailboxTurnIds: readonly string[],
  dropFacts: ChildInputDropFacts,
): boolean {
  return (
    mailboxTurnIds.length > 0 ||
    pending.some((message) => !isDroppedChildInput(message, dropFacts))
  );
}

async function listAnsweredLoopChildren(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  children: readonly ChildAgent[],
  parentMessages: readonly ChildMessage[],
): Promise<string[]> {
  if (children.length === 0 || parentMessages.length === 0) {
    return [];
  }
  const ids = children.map((child) => child.childConversationId);
  const [mailboxTurnIds, workStates] = await Promise.all([
    listActiveMailboxTurnIds(app, ids),
    getThreadWorkStates(app, ids),
  ]);
  return ids.filter((id) => {
    const turnIds = new Set([
      ...(mailboxTurnIds.get(id) ?? []),
      ...(workStates.get(id)?.execution.pendingMessages ?? []).map((message) =>
        buildDeterministicTurnId(message.inboundMessageId),
      ),
    ]);
    return parentMessages.some(
      ({ sender }) =>
        sender.conversationId === id && turnIds.has(sender.turnId),
    );
  });
}

export async function listUnreportedSiblingAgents(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  parentConversationId: string,
  childConversationId: string,
  parentMessages: readonly ChildMessage[],
): Promise<ChildAgent[]> {
  const running = (await listChildAgents(app, parentConversationId)).filter(
    (child) =>
      child.childConversationId !== childConversationId && child.running,
  );
  const answered = new Set(
    await listAnsweredLoopChildren(app, running, parentMessages),
  );
  return running.filter((child) => !answered.has(child.childConversationId));
}

export async function listUnreportedCoreSiblingAgents(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  parentConversationId: string,
  childConversationId: string,
): Promise<ChildAgent[]> {
  const [children, pending] = await Promise.all([
    listChildAgents(app, parentConversationId),
    listPendingThreadSenders(app, parentConversationId),
  ]);
  const unreported = await mapBounded(children, async (child) => {
    if (child.childConversationId === childConversationId) {
      return false;
    }
    if (child.running) {
      return true;
    }
    return (
      pending.has(child.childConversationId) &&
      (await getThreadStoppedAtMs(app, child.childConversationId)) === undefined
    );
  });
  return children.filter((_, index) => unreported[index]);
}

export type DescendantAgent = {
  conversationId: string;
  name?: string;
};

export async function listDescendantAgents(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<DescendantAgent[]> {
  const rows = await app.sql
    .db()
    .select({
      conversationId: juniorThreads.conversationId,
      name: juniorAgentBindings.name,
    })
    .from(juniorThreads)
    .innerJoin(
      threadSubtree([conversationId]),
      eq(threadSubtreeColumns.conversationId, juniorThreads.conversationId),
    )
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childConversationId, juniorThreads.conversationId),
    )
    .where(ne(juniorThreads.conversationId, conversationId))
    .orderBy(juniorThreads.conversationId);
  return rows.map((row) => ({
    conversationId: row.conversationId,
    ...(row.name ? { name: row.name } : undefined),
  }));
}

export type ParentAgent = {
  conversationId: string;
  status: StoredThreadStatus;
  updatedAtMs: number;
};

export async function listAgentRelatives(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  input: {
    conversationId: string;
    parentConversationId?: string | undefined;
  },
): Promise<{
  children: ChildAgent[];
  parent?: ParentAgent;
  self?: ChildAgent;
  siblings: ChildAgent[];
}> {
  const { conversationId, parentConversationId } = input;
  const [children, family, parent] = await Promise.all([
    listChildAgents(app, conversationId),
    parentConversationId ? listChildAgents(app, parentConversationId) : [],
    parentConversationId
      ? readParentAgent(app, parentConversationId)
      : undefined,
  ]);
  const self = family.find(
    (agent) => agent.childConversationId === conversationId,
  );
  return {
    children,
    ...(parent ? { parent } : undefined),
    ...(self ? { self } : undefined),
    siblings: family.filter(
      (agent) => agent.childConversationId !== conversationId,
    ),
  };
}

async function readParentAgent(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<ParentAgent | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      executionUpdatedAt: juniorThreads.executionUpdatedAt,
      status: threadStatusColumn(juniorThreads),
      updatedAt: juniorThreads.updatedAt,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId));
  return (
    row && {
      conversationId,
      status: row.status,
      updatedAtMs: (row.executionUpdatedAt ?? row.updatedAt).getTime(),
    }
  );
}
