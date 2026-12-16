import type { AppContext } from "@/app/context-types";
import { isPersonInput } from "@/threads/kind-behavior";
import { hydrateThreadMessages } from "@/threads/messages";
import {
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import { coerceThreadState } from "@/chat/state/thread";
import type { TurnRecord } from "@/chat/task-execution/checkpoint";
import { listActiveMailboxTurns } from "@/chat/task-execution/mailbox-turn";
import { logWarn } from "@/chat/logging";
import { getThread, isHeldByRun } from "@/chat/task-execution/state";
import { supersedeTurns } from "@/chat/task-execution/supersede-turns";
import { withThreadEventLock } from "@/thread-events/lock";
import { compat__coreTurnOpen } from "@/chat/task-execution/compat__core-exclusion";
import { ensureThreadWake, runDeferredMove } from "@/chat/task-execution/store";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { THREAD_WORK_DEFER_DELAY_MS } from "@/chat/task-execution/worker";
import type { PlacementDecision, WaitingInput } from "@/core/turn/place";

export type MainTurnsApp = Pick<
  AppContext,
  | "attachmentStorage"
  | "catalog"
  | "config"
  | "conversationTitles"
  | "gatewayProviderCopies"
  | "plugins"
  | "queue"
  | "slackAdapter"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

export async function compat__holdWhileMainRuns(
  app: Pick<AppContext, "state">,
  threadId: string,
  decisions: Map<string, PlacementDecision>,
  nowMs: number,
): Promise<Map<string, PlacementDecision>> {
  if (![...decisions.values()].some((decision) => decision.kind === "place")) {
    return decisions;
  }
  const main = await getThread({ conversationId: threadId, state: app.state });
  if (!main || !isHeldByRun(main)) return decisions;
  const until =
    (Math.floor(nowMs / THREAD_WORK_DEFER_DELAY_MS) + 1) *
    THREAD_WORK_DEFER_DELAY_MS;
  logWarn("turn.placement.held_for_main", {
    "gen_ai.conversation.id": threadId,
    "app.turn.engine": "core",
  });
  return new Map(
    [...decisions].map(([inputId, decision]) => [
      inputId,
      decision.kind === "place" ? { kind: "hold", until } : decision,
    ]),
  );
}

export async function compat__endMainWaitsForPlaced(
  app: MainTurnsApp,
  threadId: string,
  placed: readonly Pick<WaitingInput, "source">[],
): Promise<void> {
  if (!placed.some((input) => isPersonInput(input.source.kind))) return;
  if ((await openMainTurns(app, threadId)).length === 0) return;
  await withThreadEventLock(app.sql, threadId, async () => {
    const turns = await openMainTurns(app, threadId);
    if (turns.length === 0) return;
    const thread = coerceThreadState(
      await getPersistedThreadState(app, threadId),
    );
    await hydrateThreadMessages(app, {
      conversation: thread,
      conversationId: threadId,
    });
    await supersedeTurns(app, {
      conversation: thread,
      conversationId: threadId,
      turns,
    });
    await persistThreadStateById(app, threadId, { conversation: thread });
  });
}

async function openMainTurns(
  app: MainTurnsApp,
  threadId: string,
): Promise<TurnRecord[]> {
  const main = await getThread({ conversationId: threadId, state: app.state });
  if (!main || isHeldByRun(main)) return [];
  return await listActiveMailboxTurns(app, threadId);
}

export async function compat__afterCoreTurnEnds(
  app: Pick<
    AppContext,
    "config" | "queue" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  queue: ThreadWorkQueue,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  if (await compat__coreTurnOpen(app, message.conversationId)) return;
  await runDeferredMove(app, {
    conversationId: message.conversationId,
    getSlackAdapter: app.slackAdapter,
    state: app.state,
  });
  await ensureThreadWake(app, {
    conversationId: message.conversationId,
    idempotencyKey: `core-turn-ended:${message.turnId}`,
    ignoreEnqueueMarker: true,
    queue,
    state: app.state,
  });
}
