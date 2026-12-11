// Compat: exists only so main's readers keep working; delete the mailbox
// steer once they read `junior_turns`. The author's steer moves their queued
// web messages ahead: main's in its mailbox, core's as waiting inputs. Both
// engines can hold some after a flip of the configured engine.
import { and, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { steerWebPendingMessages } from "@/chat/task-execution/store";
import { steerWaitingInputsWhere } from "@/core/turn/schedule";
import { juniorTurnInbox } from "@/db/schema";
import { createEngineContext } from "@/turn-steps/engine-context";

/** Compat: steers one author's queued web messages on both engines. */
export async function compat__steerPendingMessages(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: {
    authorIds: readonly string[];
    conversationId: string;
    inboundMessageIds: readonly string[];
  },
): Promise<{ steeredInboundMessageIds: string[] }> {
  const main = await steerWebPendingMessages({ ...args, state: app.state });
  if (args.inboundMessageIds.length === 0 || args.authorIds.length === 0) {
    return main;
  }
  const core = await steerWaitingInputsWhere(
    createEngineContext(app),
    args.conversationId,
    and(
      // As main's `message.source !== "web"` check.
      sql`${juniorTurnInbox.source} ->> 'kind' = 'web'`,
      inArray(juniorTurnInbox.idempotencyKey, [...args.inboundMessageIds]),
      // As main's `message.input.authorId`, which ingress saves as the
      // payload's actor.
      inArray(sql<string>`${juniorTurnInbox.payload} -> 'actor' ->> 'userId'`, [
        ...args.authorIds,
      ]),
    )!,
  );
  return {
    steeredInboundMessageIds: [...main.steeredInboundMessageIds, ...core],
  };
}
