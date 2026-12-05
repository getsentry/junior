import type { AppContext } from "@/app/context-types";
import { isPersonInput } from "@/chat/conversations/kind-behavior";
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import {
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { listActiveMailboxTurns } from "@/chat/task-execution/mailbox-turn";
import { logWarn } from "@/chat/logging";
import { getConversation, isHeldByRun } from "@/chat/task-execution/state";
import { supersedeTurns } from "@/chat/task-execution/supersede-turns";
import { compat__coreTurnOpen } from "@/chat/task-execution/compat__core-exclusion";
import {
  ensureConversationWake,
  runDeferredMove,
} from "@/chat/task-execution/store";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { CONVERSATION_WORK_DEFER_DELAY_MS } from "@/chat/task-execution/worker";
import type { PlacementDecision, WaitingInput } from "@/core/turn/place";

/** What main's supersede of its open Turns reads and writes. */
export type MainTurnsApp = Pick<
  AppContext,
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
  app: MainTurnsApp,
  conversationId: string,
  inputs: readonly WaitingInput[],
  decisions: Map<string, PlacementDecision>,
  nowMs: number,
): Promise<Map<string, PlacementDecision>> {
  const placed = inputs.filter(
    (input) => decisions.get(input.inputId)?.kind === "place",
  );
  if (placed.length === 0) return decisions;
  const main = await getConversation({ conversationId, state: app.state });
  if (!main) return decisions;
  if (!isHeldByRun(main)) {
    if (placed.some((input) => isPersonInput(input.source.kind))) {
      await endMainWaits(app, conversationId);
    }
    return decisions;
  }
  const until = nowMs + CONVERSATION_WORK_DEFER_DELAY_MS;
  // Core waits on the other engine.
  logWarn("turn.placement.held_for_main", {
    "gen_ai.conversation.id": conversationId,
    "app.turn.engine": "core",
  });
  return new Map(
    [...decisions].map(([inputId, decision]) => [
      inputId,
      decision.kind === "place" ? { kind: "hold", until } : decision,
    ]),
  );
}

// Ends main's open mailbox Turns, such as one that waits for a sign-in, as
// main's own new input does (`supersedeOpenMailboxTurns`). Under the lock, a
// sign-in's resume either runs first and holds core, or finds its Turn ended.
async function endMainWaits(
  app: MainTurnsApp,
  conversationId: string,
): Promise<void> {
  const turns = await listActiveMailboxTurns(app, conversationId);
  if (turns.length === 0) return;
  const conversation = coerceThreadConversationState(
    await getPersistedThreadState(app, conversationId),
  );
  await hydrateConversationMessages(app, { conversation, conversationId });
  await supersedeTurns(app, { conversation, conversationId, turns });
  await persistThreadStateById(app, conversationId, { conversation });
}

/**
 * After a core Turn's end work, when no core Turn stays open, does what main
 * does after its Run ends (`completeConversationWork`): it runs the Slack
 * "Continue here" move that waited for the Turn, then wakes main's work that
 * waited for it (`compat__whileCoreIdle`).
 */
export async function compat__afterCoreTurnEnds(
  app: Pick<
    AppContext,
    "config" | "queue" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  queue: ConversationWorkQueue,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  if (await compat__coreTurnOpen(app, message.conversationId)) return;
  await runDeferredMove(app, {
    conversationId: message.conversationId,
    getSlackAdapter: app.slackAdapter,
    state: app.state,
  });
  await ensureConversationWake(app, {
    conversationId: message.conversationId,
    idempotencyKey: `core-turn-ended:${message.turnId}`,
    // Main's deferral sent a delayed wake, which this one comes before.
    ignoreEnqueueMarker: true,
    queue,
    state: app.state,
  });
}
