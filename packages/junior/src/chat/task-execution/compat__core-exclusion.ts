import { and, eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { isPersonInput } from "@/threads/kind-behavior";
import { withThreadEventLock } from "@/thread-events/lock";
import { publishEndedTurns } from "@/core/turn/ended";
import { dropUnreadInputs, findWaitingInputs } from "@/core/turn/inbox";
import { endTurns, findOpenTurns, SUPERSEDED_END } from "@/core/turn/state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema";
import type { WriteWhileOtherEngineIdle } from "@/chat/task-execution/state";
import { createEngineContext } from "@/turn-steps/engine-context";
import { logException } from "@/chat/logging";

export async function compat__coreTurnOpen(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<boolean> {
  const open = await findOpenTurns({ executor: app.sql }, threadId);
  return open.length > 0;
}

export function compat__whileCoreIdle(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  threadId: string,
): WriteWhileOtherEngineIdle {
  return async (write, waiting) => {
    const written = await withThreadEventLock(app.sql, threadId, async () => {
      const open = await findOpenTurns({ executor: app.sql }, threadId);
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
      await endWaits(app, threadId);
      await write();
      return "waits_ended";
    });
    if (written === "waits_ended") {
      await publishEndedTurns(createEngineContext(app), threadId).catch(
        (error: unknown) => {
          logException(error, "conversation.core_turn_end.publish_failed", {
            "gen_ai.conversation.id": threadId,
          });
        },
      );
    }
    return written !== "busy";
  };
}

async function endWaits(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<void> {
  const ended = await endTurns(
    { executor: app.sql },
    and(
      eq(juniorTurns.conversationId, threadId),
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

export async function compat__wakeCoreAfterMainRun(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  threadId: string,
  runEndedAtMs: number,
): Promise<void> {
  try {
    const { inputs } = await findWaitingInputs({ executor: app.sql }, threadId);
    if (inputs.length === 0) return;
    await publishWake(createEngineContext(app), threadId, {
      idempotencyKey: `main-run-ended:${threadId}:${runEndedAtMs}`,
    });
  } catch (error) {
    logException(error, "conversation.core_wake.failed", {
      "gen_ai.conversation.id": threadId,
    });
  }
}
