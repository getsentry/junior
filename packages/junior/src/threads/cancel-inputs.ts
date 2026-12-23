import { and, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { threadWorkOpen } from "@/threads/sql/status";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import { dropUnclaimedInputsWhere } from "@/core/turn/schedule";
import { juniorTurnInbox } from "@/db/schema";
import { createEngineContext } from "@/turn-steps/engine-context";

export async function cancelPendingInputs(
  app: Pick<
    AppContext,
    "config" | "queue" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  args: {
    threadId: string;
    inboundMessageIds?: readonly string[];
    receivedBeforeMs?: number;
  },
): Promise<{
  cancelledInboundMessageIds: string[];
}> {
  const dropped = await dropUnclaimedInputsWhere(
    createEngineContext(app),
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
  await clearSlackReceipts(app, dropped);
  if (dropped.length > 0) {
    await settleDroppedWork(app, args.threadId);
  }
  return {
    cancelledInboundMessageIds: dropped.map((input) => input.idempotencyKey),
  };
}

async function settleDroppedWork(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  if (await threadWorkOpen(db, threadId)) return;
  await setThreadStatus(db, [threadId], {
    status: "idle",
    replaces: "working",
  });
}
