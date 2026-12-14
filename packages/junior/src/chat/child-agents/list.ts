import type { AppContext } from "@/app/context-types";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { mapBounded } from "@/fan-out";
import { threadSubtree, threadSubtreeColumns } from "@/threads/sql/subtree";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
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
import {
  juniorAgentBindings,
  juniorThreadEvents,
  juniorThreads,
} from "@/db/schema";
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

/** Bound the child agents that one listing reads. */
const CHILD_AGENT_LIST_LIMIT = 200;

/**
 * List the direct child agents of one parent Conversation, with the newest
 * activity first. The state comes from each child's Turns and mailbox, not
 * from model output. Each child agent stores its agent config, so older
 * children of a parent, such as ones that a removed feature created, are not
 * listed. A child is `running` while it is not stopped and a Turn or input
 * that answers its parent is open. `status` is its stored status.
 * `lastResult` is how its newest finished Turn that was not stopped ended:
 * the status that `readTurnUpdate` gives it, or `failed`.
 */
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
      // A child's work is on one Turn engine, so it has open work when either
      // engine has some.
      coreWork: hasOpenWorkSql(juniorThreads.conversationId),
      workingSince: turnStartedAtSql(juniorThreads.conversationId),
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
    // The limit keeps the newest activity, so a child with open work stays
    // in the listing.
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
    // Every child agent stores its kind.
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
      // The task text stays in the child's transcript. The spawn title
      // names it.
      ...(row.title ? { title: row.title } : undefined),
      updatedAtMs: (row.executionUpdatedAt ?? row.updatedAt).getTime(),
      ...(row.status === "working" && row.workingSince
        ? { workingSinceMs: row.workingSince.getTime() }
        : undefined),
    };
  });
  return children.sort((left, right) => right.updatedAtMs - left.updatedAtMs);
}

/**
 * SQL: when the open Turn of a Conversation started, from the `turn_started`
 * event that both Turn engines write. Null when its latest Turn event is an
 * end, such as while a new Turn waits in the queue.
 */
function turnStartedAtSql(conversationId: AnyPgColumn) {
  const events = juniorThreadEvents;
  return sql<Date | null>`(select case when ${events.type} = 'turn_started' then ${events.createdAt} end
    from ${events}
    where ${and(
      eq(events.conversationId, conversationId),
      inArray(events.type, ["turn_started", "turn_completed", "turn_failed"]),
    )}
    order by ${events.seq} desc limit 1)`.mapWith(events.createdAt);
}

/** List the ids of the child agents of one parent that have open work. */
export async function listOpenChildAgents(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  parentConversationId: string,
): Promise<string[]> {
  return (await listChildAgents(app, parentConversationId))
    .filter((child) => child.running)
    .map((child) => child.childConversationId);
}

/**
 * Return whether a child has work that will answer its parent: `pending`
 * input that waits in the mailbox until its Turn commits it, such as a Watch
 * Event in its debounce window, or an open mailbox Turn. Every Turn of a
 * child answers its parent, whoever started it.
 */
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

// The children whose open Conversation loop Turn has a reply in the parent's
// mailbox. Before its first checkpoint, a Turn's id comes from its input, and
// any pending input may start it, so each one gives a candidate id.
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

/**
 * List the other child agents of one parent that still run and have not
 * answered. A running child whose open Turn's result is already among
 * `parentMessages`, the child replies and results that reached the parent's
 * mailbox, has answered, so it does not count.
 */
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

/**
 * List the other child agents of one core parent that have not reported
 * yet: they still run, or their update waits in the outbox. An update in the
 * parent's inbox has reported, and a stopped child's waiting update drops in
 * `starterUpdateInput`. Call it under the parent's child agent lock, so of
 * two siblings that report at once only the first names the other.
 */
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

/** One child agent below a Conversation, at any depth. */
export type DescendantAgent = {
  conversationId: string;
  /** The agent binding name. An unnamed child agent has none. */
  name?: string;
};

/**
 * List every child agent below one Conversation, at any depth. A parent owns
 * the work of its child agents and of their child agents. The list never has
 * the Conversation itself, its parent, or a sibling.
 */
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

/** The parent of a child agent, with its status and latest activity. */
export type ParentAgent = {
  conversationId: string;
  status: StoredThreadStatus;
  updatedAtMs: number;
};

/**
 * List the agents that one Conversation can see. A root Conversation sees
 * only its child agents. A child agent also sees itself, its parent, and the
 * other child agents of its parent.
 */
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
