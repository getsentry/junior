import { and, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { steerWebPendingMessages } from "@/chat/task-execution/store";
import { steerWaitingInputsWhere } from "@/core/turn/schedule";
import { juniorTurnInbox } from "@/db/schema";
import { createEngineContext } from "@/turn-steps/engine-context";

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
      sql`${juniorTurnInbox.source} ->> 'kind' = 'web'`,
      inArray(juniorTurnInbox.idempotencyKey, [...args.inboundMessageIds]),
      inArray(sql<string>`${juniorTurnInbox.payload} -> 'actor' ->> 'userId'`, [
        ...args.authorIds,
      ]),
    )!,
  );
  return {
    steeredInboundMessageIds: [...main.steeredInboundMessageIds, ...core],
  };
}
