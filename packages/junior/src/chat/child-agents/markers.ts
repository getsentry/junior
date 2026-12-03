/**
 * Dashboard records for child agent work. The parent Conversation gets one
 * `subagent_started` and one `subagent_ended` event for each parent message
 * to a child. These records are for the dashboard only: no runtime rule
 * reads them.
 */
import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import { and, eq, inArray } from "drizzle-orm";
import { readAgentConfig } from "@/chat/conversations/agent-config";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { findOpenInputKeys, findTurnInputs } from "@/core/turn/inbox";
import { juniorConversationEvents } from "@/db/schema";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";
import { readChildConversationSender } from "./child-input";

// The dashboard labels each child row with this kind.
const SUBAGENT_KIND = "agent";
const SUBAGENT_STARTED_KEY_PREFIX = "subagent_started:";
const SUBAGENT_ENDED_KEY_PREFIX = "subagent_ended:";

/**
 * The fields of one `subagent_started` marker. `markerId`, the id of the
 * parent message, names the marker and its `subagent_ended`. A retry with
 * the same id writes nothing.
 */
export type SubagentStart = {
  agentName?: string | undefined;
  childConversationId: string;
  createdAtMs: number;
  input: string;
  markerId: string;
  parentConversationId: string;
  parentToolCallId: string;
  reasoningLevel?: TurnReasoningLevel | undefined;
  title?: string | undefined;
};

/**
 * Record in the parent Conversation that a child agent got one task or
 * message. Write it before the input reaches the child's mailbox, so the
 * child cannot end first.
 */
export async function recordSubagentStartedMarker(
  app: Pick<AppContext, "stores">,
  start: SubagentStart,
): Promise<void> {
  await app.stores.events.append(start.parentConversationId, [
    {
      idempotencyKey: `${SUBAGENT_STARTED_KEY_PREFIX}${start.markerId}`,
      data: {
        type: "subagent_started",
        subagentInvocationId: start.markerId,
        subagentKind: SUBAGENT_KIND,
        childConversationId: start.childConversationId,
        ...(start.agentName ? { agentName: start.agentName } : undefined),
        parentToolCallId: start.parentToolCallId,
        task: start.input,
        ...(start.title ? { title: start.title } : undefined),
        ...(start.reasoningLevel
          ? { reasoningLevel: start.reasoningLevel }
          : undefined),
      },
      createdAtMs: start.createdAtMs,
    },
  ]);
}

/** How the child work that one marker names ended. */
export type SubagentOutcome = "aborted" | "blocked" | "error" | "success";

/**
 * Record in the parent Conversation how the work of a child agent ended.
 * Each parent message has its own `subagent_started` marker, named by the
 * message id, and each one that the child already took ends with `outcome`.
 * A parent message that still waits in the child's mailbox stays open,
 * because later work reads it, unless `includeWaiting` is set, as for a stop
 * that skips it. Write it before the child's result reaches the parent.
 */
export async function recordChildAgentEnded(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  childConversationId: string,
  outcome: SubagentOutcome,
  options: {
    includeWaiting?: boolean;
    nowMs?: number;
    state?: StateAdapter | undefined;
  } = {},
): Promise<void> {
  // Only a child agent stores an agent config. Its parent messages are the
  // only input with these markers.
  if (!(await readAgentConfig(app, childConversationId))) {
    return;
  }
  const work = await getConversationWorkState({
    conversationId: childConversationId,
    state: options.state ?? app.state,
  });
  const running = new Set(work?.runningInboundMessageIds);
  const waiting = new Set(
    options.includeWaiting
      ? []
      : (work?.messages ?? [])
          .map((message) => message.inboundMessageId)
          .filter((id) => !running.has(id)),
  );
  // `inboundMessageIds` holds every id the mailbox got, waiting ones too,
  // and a drop keeps them.
  const taken = (work?.execution.inboundMessageIds ?? []).filter(
    (id) => !waiting.has(id),
  );
  await endTakenMarkers(
    app,
    childConversationId,
    taken,
    outcome,
    options.nowMs ?? Date.now(),
  );
}

/**
 * Record in the parent Conversation how one core Turn of a child agent
 * ended. The parent messages that the Turn read end with `outcome`. One that
 * waits for a later Turn is not an input of this Turn, so it stays open.
 */
export async function recordCoreChildAgentEnded(
  app: Pick<AppContext, "sql" | "stores">,
  childConversationId: string,
  turnId: string,
  outcome: SubagentOutcome,
): Promise<void> {
  const inputs = await findTurnInputs({ executor: app.sql }, turnId);
  await endTakenMarkers(
    app,
    childConversationId,
    inputs.map((input) => input.idempotencyKey),
    outcome,
    Date.now(),
  );
}

/**
 * Record in the parent Conversation that a child agent stops: the parent
 * messages that it runs or that wait for it end as `aborted`. Call it before
 * the stop cancels them. Each engine reads its own state of the child's work.
 */
export async function recordStoppedChildAgentEnded(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  childConversationId: string,
  options: { nowMs?: number | undefined; state?: StateAdapter | undefined },
): Promise<void> {
  if (app.config.turnEngine !== "core") {
    await recordChildAgentEnded(app, childConversationId, "aborted", {
      includeWaiting: true,
      nowMs: options.nowMs,
      state: options.state,
    });
    return;
  }
  await endTakenMarkers(
    app,
    childConversationId,
    await findOpenInputKeys({ executor: app.sql }, childConversationId),
    "aborted",
    options.nowMs ?? Date.now(),
  );
}

// Ends the open markers of the parent messages that the child took.
async function endTakenMarkers(
  app: Pick<AppContext, "sql" | "stores">,
  childConversationId: string,
  taken: readonly string[],
  outcome: SubagentOutcome,
  nowMs: number,
): Promise<void> {
  if (taken.length === 0) {
    return;
  }
  const sender = await readChildConversationSender(app, childConversationId);
  if (!sender) {
    return;
  }
  const keys = await app.sql
    .db()
    .select({ idempotencyKey: juniorConversationEvents.idempotencyKey })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(
          juniorConversationEvents.conversationId,
          sender.parentConversationId,
        ),
        inArray(
          juniorConversationEvents.idempotencyKey,
          taken.flatMap((id) => [
            `${SUBAGENT_STARTED_KEY_PREFIX}${id}`,
            `${SUBAGENT_ENDED_KEY_PREFIX}${id}`,
          ]),
        ),
      ),
    );
  const found = new Set(keys.map((row) => row.idempotencyKey));
  const open = taken.filter(
    (id) =>
      found.has(`${SUBAGENT_STARTED_KEY_PREFIX}${id}`) &&
      !found.has(`${SUBAGENT_ENDED_KEY_PREFIX}${id}`),
  );
  if (open.length > 0) {
    await appendSubagentEnded(
      app,
      sender.parentConversationId,
      open,
      outcome,
      nowMs,
    );
  }
}

// A marker that already ended keeps its outcome: its key is taken.
async function appendSubagentEnded(
  app: Pick<AppContext, "stores">,
  parentConversationId: string,
  markerIds: readonly string[],
  outcome: SubagentOutcome,
  createdAtMs: number,
): Promise<void> {
  await app.stores.events.append(
    parentConversationId,
    markerIds.map((id) => ({
      idempotencyKey: `${SUBAGENT_ENDED_KEY_PREFIX}${id}`,
      data: { type: "subagent_ended", subagentInvocationId: id, outcome },
      createdAtMs,
    })),
  );
}
