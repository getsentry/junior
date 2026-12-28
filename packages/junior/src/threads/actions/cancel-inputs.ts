import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { and, inArray, sql } from "drizzle-orm";
import { threadWorkOpen } from "@/threads/sql/status";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { runTurnHooks } from "@/chat/core-hooks/turn-hooks";
import { dropUnclaimedInputsWhere } from "@/core/turn/schedule";
import { juniorTurnInbox } from "@/db/schema";
import { schedulingContext } from "@/turn-records/scheduling";

export async function cancelPendingInputs(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext,
  args: {
    threadId: string;
    inboundMessageIds?: readonly string[];
    receivedBeforeMs?: number;
  },
): Promise<{
  cancelledInboundMessageIds: string[];
}> {
  const dropped = await dropUnclaimedInputsWhere(
    schedulingContext(app),
    args.threadId,
    and(
      sql`${juniorTurnInbox.source} ->> 'kind' in ('web', 'slack')`,
      args.inboundMessageIds
        ? inArray(juniorTurnInbox.idempotencyKey, [...args.inboundMessageIds])
        : undefined,
      args.receivedBeforeMs === undefined
        ? undefined
        : sql`coalesce((${juniorTurnInbox.payload} ->> 'receivedAtMs')::double precision, extract(epoch from ${juniorTurnInbox.createdAt}) * 1000) <= ${args.receivedBeforeMs}`,
    ),
  );
  await runTurnHooks(app, (hooks) => hooks.inputsDropped?.(dropped));
  if (dropped.length > 0) {
    await settleDroppedWork(app, args.threadId);
  }
  return {
    cancelledInboundMessageIds: dropped.map((input) => input.idempotencyKey),
  };
}

async function settleDroppedWork(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  if (await threadWorkOpen(db, threadId)) return;
  await setThreadStatus(db, [threadId], {
    status: "idle",
    replaces: "working",
  });
}
