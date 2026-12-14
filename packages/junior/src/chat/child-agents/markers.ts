import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import { and, eq, inArray } from "drizzle-orm";
import { readAgentConfig } from "@/threads/agent-config";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { findOpenInputKeys, findTurnInputs } from "@/core/turn/inbox";
import { juniorThreadEvents } from "@/db/schema";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";
import { readChildThreadSender } from "./child-input";

const SUBAGENT_KIND = "agent";
const SUBAGENT_STARTED_KEY_PREFIX = "subagent_started:";
const SUBAGENT_ENDED_KEY_PREFIX = "subagent_ended:";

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

export type SubagentOutcome = "aborted" | "blocked" | "error" | "success";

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
  if (!(await readAgentConfig(app, childConversationId))) {
    return;
  }
  const work = await getThreadWorkState({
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

export async function recordStoppedChildAgentEnded(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  childConversationId: string,
  options: { nowMs?: number | undefined; state?: StateAdapter | undefined },
): Promise<void> {
  await recordChildAgentEnded(app, childConversationId, "aborted", {
    includeWaiting: true,
    nowMs: options.nowMs,
    state: options.state,
  });
  await endTakenMarkers(
    app,
    childConversationId,
    await findOpenInputKeys({ executor: app.sql }, childConversationId),
    "aborted",
    options.nowMs ?? Date.now(),
  );
}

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
  const sender = await readChildThreadSender(app, childConversationId);
  if (!sender) {
    return;
  }
  const keys = await app.sql
    .db()
    .select({ idempotencyKey: juniorThreadEvents.idempotencyKey })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, sender.parentConversationId),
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
    await appendSubagentEnded(
      app,
      sender.parentConversationId,
      open,
      outcome,
      nowMs,
    );
  }
}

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
