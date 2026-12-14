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

/** What main's supersede of its open Turns reads and writes. */
export type MainTurnsApp = Pick<
  AppContext,
  | "attachmentStorage"
  | "catalog"
  | "config"
  | "conversationTitles"
  | "gatewayProviderCopies"
  | "plugins"
  | "queue"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

/**
 * Holds each Turn that core would place while a main Run holds the
 * Conversation, as main's worker waits while a lease is active. `decide` runs
 * under the lock that main writes its lease under (`compat__whileCoreIdle`),
 * so the two engines never both start. Each hold reads main's state again;
 * main's Run end wakes core sooner (`compat__wakeCoreAfterMainRun`).
 */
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
  // The next point on a fixed grid, so every placement in the same window
  // gives the same `until`, and core's keyed wake keeps one wake per
  // Conversation, however many wakes arrive while main's Run lasts.
  const until =
    (Math.floor(nowMs / THREAD_WORK_DEFER_DELAY_MS) + 1) *
    THREAD_WORK_DEFER_DELAY_MS;
  // Core waits on the other engine.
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

/**
 * After core commits a person's placed input, ends main's open mailbox Turns,
 * such as one that waits for a sign-in, as main's own new input does
 * (`supersedeOpenMailboxTurns`). Main's state is no part of core's commit, so
 * this runs after it, under the lock again; a sign-in's resume that took
 * main's lease meanwhile keeps its Turn.
 */
export async function compat__endMainWaitsForPlaced(
  app: MainTurnsApp,
  threadId: string,
  placed: readonly Pick<WaitingInput, "source">[],
): Promise<void> {
  if (!placed.some((input) => isPersonInput(input.source.kind))) return;
  // Most placements find none, so only those that do take the lock.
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

// Main's open mailbox Turns while no main Run holds the Conversation.
async function openMainTurns(
  app: MainTurnsApp,
  threadId: string,
): Promise<TurnRecord[]> {
  const main = await getThread({ conversationId: threadId, state: app.state });
  if (!main || isHeldByRun(main)) return [];
  return await listActiveMailboxTurns(app, threadId);
}

/**
 * After a core Turn's end work, when no core Turn stays open, does what main
 * does after its Run ends (`completeThreadWork`): it runs the Slack
 * "Continue here" move that waited for the Turn, then wakes main's work that
 * waited for it (`compat__whileCoreIdle`).
 */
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
    // Main's deferral sent a delayed wake, which this one comes before.
    ignoreEnqueueMarker: true,
    queue,
    state: app.state,
  });
}
