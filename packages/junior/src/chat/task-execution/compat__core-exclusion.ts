import { and, eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { isPersonInput } from "@/chat/conversations/kind-behavior";
import { withConversationEventLock } from "@/conversation-events/lock";
import { publishEndedTurns } from "@/core/turn/ended";
import { dropUnreadInputs, findWaitingInputs } from "@/core/turn/inbox";
import { endTurns, findOpenTurns, SUPERSEDED_END } from "@/core/turn/state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema";
import type { WriteWhileOtherEngineIdle } from "@/chat/task-execution/state";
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
 * Main's lease write, under the lock that core places Turns under, only
 * while no core Turn runs. Queue sends stay on the deployment that sent
 * them, so both engines run after a flip of `JUNIOR_TURN_ENGINE`. A person's
 * input ends core Turns that only wait, such as for a sign-in, as main's new
 * input ends its own (`supersedeOpenMailboxTurns`).
 */
export function compat__whileCoreIdle(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  conversationId: string,
): WriteWhileOtherEngineIdle {
  return async (write, waiting) => {
    const written = await withConversationEventLock(
      app.sql,
      conversationId,
      async () => {
        const open = await findOpenTurns({ executor: app.sql }, conversationId);
        if (open.length === 0) {
          await write();
          return "idle";
        }
        if (
          !open.every((turn) => turn.state === "waiting") ||
          !waiting.some((message) => isPersonInput(message.source))
        ) {
          return "busy";
        }
        await endWaits(app, conversationId);
        await write();
        return "waits_ended";
      },
    );
    if (written === "waits_ended") {
      // Core's end work of each ended Turn, as for its own superseded waits.
      // The lease is written, so a failure must not fail its write: core's
      // sweep sends the ends that no call sent (`core/turn/sweep.ts`).
      await publishEndedTurns(createEngineContext(app), conversationId).catch(
        (error: unknown) => {
          logException(error, "conversation.core_turn_end.publish_failed", {
            "gen_ai.conversation.id": conversationId,
          });
        },
      );
    }
    return written !== "busy";
  };
}

// Ends the Conversation's waiting core Turns as superseded and drops their
// unread inputs, as core's newer wait ends an older one (`cancelOlderWaits`).
async function endWaits(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<void> {
  const ended = await endTurns(
    { executor: app.sql },
    and(
      eq(juniorTurns.conversationId, conversationId),
      eq(juniorTurns.state, "waiting"),
    ),
    SUPERSEDED_END,
    {
      waitReasons: null,
      waitUntil: null,
      waitKind: null,
      leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
    },
    [],
  );
  await dropUnreadInputs({ executor: app.sql }, ended);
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
