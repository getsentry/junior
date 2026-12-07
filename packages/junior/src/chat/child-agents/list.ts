import type { AppContext } from "@/app/context-types";
import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import { mapBounded } from "@/core/fan-out";
import type { Source } from "@sentry/junior-plugin-api";
import {
  conversationSubtree,
  conversationSubtreeColumns,
} from "@/chat/conversations/sql/subtree";
import * as z from "zod";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import { conversationLastTurnOutcomeSql } from "@/chat/conversations/sql/status";
import { getConversationStoppedAtMs } from "@/chat/conversations/stop-state";
import {
  conversationStatusColumn,
  type StoredConversationStatus,
} from "@/chat/conversations/sql/stored-status";
import { TURN_OUTCOME_STATUSES } from "@/chat/conversations/turn-update";
import { hasOpenWorkSql } from "@/core/turn/inbox";
import { listPendingConversationSenders } from "@/delivery/conversation-pending";
import { juniorAgentBindings, juniorConversations } from "@/db/schema";
import {
  listActiveMailboxTurns,
  listActiveMailboxTurnSources,
} from "@/chat/task-execution/mailbox-turn";
import {
  getConversationWorkState,
  getConversationWorkStates,
  type InboundMessage,
} from "@/chat/task-execution/store";
import type { ChildMessage } from "./child-message";
import {
  isDroppedChildInput,
  readChildInputDropFacts,
  type ChildInputDropFacts,
} from "./child-input";
import type { ChildAgent } from "./types";

const childConversationKindSchema = z.enum(["thread", "task"]);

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
      archivedAt: juniorConversations.archivedAt,
      conversationId: juniorConversations.conversationId,
      // A child's work is on one Turn engine, so it has open work when either
      // engine has some.
      coreWork: hasOpenWorkSql(juniorConversations.conversationId),
      executionUpdatedAt: juniorConversations.executionUpdatedAt,
      kind: juniorConversations.kind,
      lastTurnOutcome: conversationLastTurnOutcomeSql(juniorConversations),
      status: conversationStatusColumn(juniorConversations),
      stoppedAt: juniorConversations.stoppedAt,
      title: juniorConversations.title,
      updatedAt: juniorConversations.updatedAt,
    })
    .from(juniorConversations)
    .leftJoin(
      juniorAgentBindings,
      eq(
        juniorAgentBindings.childConversationId,
        juniorConversations.conversationId,
      ),
    )
    .where(
      and(
        eq(juniorConversations.parentConversationId, parentConversationId),
        isNotNull(juniorConversations.agentConfig),
      ),
    )
    // The limit keeps the newest activity, so a child with open work stays
    // in the listing.
    .orderBy(
      desc(
        sql`coalesce(${juniorConversations.executionUpdatedAt}, ${juniorConversations.updatedAt})`,
      ),
    )
    .limit(CHILD_AGENT_LIST_LIMIT);
  const ids = rows.map((row) => row.conversationId);
  const [workStates, mailboxTurnSources] = await Promise.all([
    getConversationWorkStates(app, ids),
    listActiveMailboxTurnSources(app, ids),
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
    const kind = childConversationKindSchema.parse(row.kind);
    const running =
      !row.stoppedAt &&
      (row.coreWork ||
        runsOnConversationLoop(
          pendingInput(row.conversationId),
          mailboxTurnSources.get(row.conversationId) ?? [],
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
    };
  });
  return children.sort((left, right) => right.updatedAtMs - left.updatedAtMs);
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
function runsOnConversationLoop(
  pending: readonly InboundMessage[],
  mailboxTurnSources: ReadonlyArray<Source | undefined>,
  dropFacts: ChildInputDropFacts,
): boolean {
  return (
    mailboxTurnSources.length > 0 ||
    pending.some((message) => !isDroppedChildInput(message, dropFacts))
  );
}

/**
 * List the ids of a child's open Turns on the Conversation loop. A Turn keeps
 * its input in the mailbox until it commits it, so before its first
 * checkpoint its id comes from its first input. Attempt selection can take
 * any pending input first, so each one gives a candidate id.
 */
async function listOpenLoopTurnIds(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
) {
  const [turns, work] = await Promise.all([
    listActiveMailboxTurns(app, conversationId),
    getConversationWorkState({ state: app.state, conversationId }),
  ]);
  return [
    ...turns.map((turn) => turn.turnId),
    ...(work?.execution.pendingMessages ?? []).map((message) =>
      buildDeterministicTurnId(message.inboundMessageId),
    ),
  ];
}

// The children whose open Conversation loop Turn has a reply in the parent's
// mailbox.
async function listAnsweredLoopChildren(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  children: readonly ChildAgent[],
  parentMessages: readonly ChildMessage[],
): Promise<string[]> {
  if (children.length === 0 || parentMessages.length === 0) {
    return [];
  }
  const answered = await mapBounded(
    children,
    async ({ childConversationId }) => {
      const turnIds = await listOpenLoopTurnIds(app, childConversationId);
      return parentMessages.some(
        ({ sender }) =>
          sender.conversationId === childConversationId &&
          turnIds.includes(sender.turnId),
      )
        ? childConversationId
        : undefined;
    },
  );
  return answered.filter((id) => id !== undefined);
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
    listPendingConversationSenders(app, parentConversationId),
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
      (await getConversationStoppedAtMs(app, child.childConversationId)) ===
        undefined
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
      conversationId: juniorConversations.conversationId,
      name: juniorAgentBindings.name,
    })
    .from(juniorConversations)
    .innerJoin(
      conversationSubtree([conversationId]),
      eq(
        conversationSubtreeColumns.conversationId,
        juniorConversations.conversationId,
      ),
    )
    .leftJoin(
      juniorAgentBindings,
      eq(
        juniorAgentBindings.childConversationId,
        juniorConversations.conversationId,
      ),
    )
    .where(ne(juniorConversations.conversationId, conversationId))
    .orderBy(juniorConversations.conversationId);
  return rows.map((row) => ({
    conversationId: row.conversationId,
    ...(row.name ? { name: row.name } : undefined),
  }));
}

/** The parent of a child agent, with its status and latest activity. */
export type ParentAgent = {
  conversationId: string;
  status: StoredConversationStatus;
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
      executionUpdatedAt: juniorConversations.executionUpdatedAt,
      status: conversationStatusColumn(juniorConversations),
      updatedAt: juniorConversations.updatedAt,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return (
    row && {
      conversationId,
      status: row.status,
      updatedAtMs: (row.executionUpdatedAt ?? row.updatedAt).getTime(),
    }
  );
}
