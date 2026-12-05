import type { AppContext } from "@/app/context-types";
import { withConversationEventLock } from "@/conversation-events/lock";
import { findWaitingInputs, hasInput } from "@/core/turn/inbox";
import { findOpenTurns } from "@/core/turn/state";
import { publishWake } from "@/core/turn/wake";
import type {
  SaveUnlessOtherEngineSaved,
  WriteWhileOtherEngineIdle,
} from "@/chat/task-execution/state";
import { createEngineContext } from "@/turn-steps/engine-context";
import { logException } from "@/chat/logging";

/** True while the Conversation has a queued, running, or waiting core Turn. */
export async function compat__coreTurnOpen(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const open = await findOpenTurns({ executor: app.sql }, conversationId);
  return open.length > 0;
}

/**
 * Main's lease write, under the lock that core places Turns under
 * (`placeInputs`), only while the Conversation has no open core Turn. One
 * engine runs a Conversation at a time, also while a deploy flips
 * `JUNIOR_TURN_ENGINE`: queue sends stay on the deployment that sent them,
 * so both engines' workers run after a flip.
 */
export function compat__whileCoreIdle(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): WriteWhileOtherEngineIdle {
  return (write) =>
    withConversationEventLock(app.sql, conversationId, async () => {
      if (await compat__coreTurnOpen(app, conversationId)) return false;
      await write();
      return true;
    });
}

/**
 * Main's save of an inbound message only while core has no input with its
 * id. It runs under the mailbox lock, which core's save takes too
 * (`compat__withMainSavedKeys`), so a Slack retry that reaches the other
 * deployment after a flip is saved once. Core's input key is main's inbound
 * message id.
 */
export function compat__unlessCoreSaved(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  inboundMessageId: string,
): SaveUnlessOtherEngineSaved {
  return async (save) =>
    (await hasInput(
      { executor: app.sql },
      { conversationId, idempotencyKey: inboundMessageId },
    ))
      ? "saved_by_other_engine"
      : await save();
}

/**
 * Wakes core after main's Run ends when core inputs wait, which core held
 * while the Run held the Conversation (`compat__holdWhileMainRuns`). Its
 * failure is logged here, so it never fails the Run that already finished;
 * core's sweep wakes the waiting inputs later.
 */
export async function compat__wakeCoreAfterMainRun(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  conversationId: string,
  runEndedAtMs: number,
): Promise<void> {
  try {
    const { inputs } = await findWaitingInputs(
      { executor: app.sql },
      conversationId,
    );
    if (inputs.length === 0) return;
    await publishWake(createEngineContext(app), conversationId, {
      idempotencyKey: `main-run-ended:${conversationId}:${runEndedAtMs}`,
    });
  } catch (error) {
    logException(error, "conversation.core_wake.failed", {
      "gen_ai.conversation.id": conversationId,
    });
  }
}
