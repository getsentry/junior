import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { and, eq, inArray } from "drizzle-orm";
import { findOpenInputKeys, findTurnInputs } from "@/core/turn/inbox";
import { juniorThreadEvents } from "@/db/schema";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";
import { readChildThreadSender } from "@/threads/sql/child-agents";

const SUBAGENT_KIND = "agent";
const SUBAGENT_STARTED_KEY_PREFIX = "subagent_started:";
const SUBAGENT_ENDED_KEY_PREFIX = "subagent_ended:";

export type SubagentStart = {
  agentName?: string | undefined;
  childThreadId: string;
  createdAtMs: number;
  input: string;
  markerId: string;
  parentThreadId: string;
  parentToolCallId: string;
  reasoningLevel?: TurnReasoningLevel | undefined;
  title?: string | undefined;
};

export async function recordSubagentStartedMarker(
  app: Pick<ThreadsContext, "stores">,
  start: SubagentStart,
): Promise<void> {
  await app.stores.events.append(start.parentThreadId, [
    {
      idempotencyKey: `${SUBAGENT_STARTED_KEY_PREFIX}${start.markerId}`,
      data: {
        type: "subagent_started",
        subagentInvocationId: start.markerId,
        subagentKind: SUBAGENT_KIND,
        childThreadId: start.childThreadId,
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

export type SubagentOutcome = "aborted" | "blocked" | "error" | "success";

export async function recordCoreChildAgentEnded(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  childThreadId: string,
  turnId: string,
  outcome: SubagentOutcome,
): Promise<void> {
  const inputs = await findTurnInputs({ executor: app.sql }, turnId);
  await endTakenMarkers(
    app,
    childThreadId,
    inputs.map((input) => input.idempotencyKey),
    outcome,
    Date.now(),
  );
}

export async function recordStoppedChildAgentEnded(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  childThreadId: string,
  options: { nowMs?: number | undefined },
): Promise<void> {
  await endTakenMarkers(
    app,
    childThreadId,
    await findOpenInputKeys({ executor: app.sql }, childThreadId),
    "aborted",
    options.nowMs ?? Date.now(),
  );
}

async function endTakenMarkers(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  childThreadId: string,
  taken: readonly string[],
  outcome: SubagentOutcome,
  nowMs: number,
): Promise<void> {
  if (taken.length === 0) {
    return;
  }
  const sender = await readChildThreadSender(app, childThreadId);
  if (!sender) {
    return;
  }
  const keys = await app.sql
    .db()
    .select({ idempotencyKey: juniorThreadEvents.idempotencyKey })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, sender.parentThreadId),
        inArray(
          juniorThreadEvents.idempotencyKey,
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
    await appendSubagentEnded(app, sender.parentThreadId, open, outcome, nowMs);
  }
}

async function appendSubagentEnded(
  app: Pick<ThreadsContext, "stores">,
  parentThreadId: string,
  markerIds: readonly string[],
  outcome: SubagentOutcome,
  createdAtMs: number,
): Promise<void> {
  await app.stores.events.append(
    parentThreadId,
    markerIds.map((id) => ({
      idempotencyKey: `${SUBAGENT_ENDED_KEY_PREFIX}${id}`,
      data: { type: "subagent_ended", subagentInvocationId: id, outcome },
      createdAtMs,
    })),
  );
}
