// Compat: exists only so main's readers keep working; delete the mailbox
// cancel once they read `junior_turns`. A participant's cancel drops queued
// person messages: main's from its mailbox, core's as the inputs that no
// attempt claimed, so the running Turn goes on without them. Both engines
// can hold some after a flip of the configured engine.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { mainExecutionIsActiveSql } from "@/chat/conversations/sql/status";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import {
  cancelHumanFacingPendingMessages,
  type InboundMessage,
} from "@/chat/task-execution/store";
import { dropUnclaimedInputsWhere } from "@/core/turn/schedule";
import { juniorConversations, juniorTurnInbox, juniorTurns } from "@/db/schema";
import { createEngineContext } from "@/turn-steps/engine-context";
import { compat__personInputMessages } from "@/turn-steps/compat__person-input-messages";

/** Compat: drops a Conversation's queued person messages. */
export async function compat__cancelPendingMessages(
  app: Pick<
    AppContext,
    "config" | "queue" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  args: {
    conversationId: string;
    inboundMessageIds?: readonly string[];
    receivedBeforeMs?: number;
  },
): Promise<{
  cancelledInboundMessageIds: string[];
  cancelledMessages: InboundMessage[];
}> {
  const main = await cancelHumanFacingPendingMessages(app, {
    ...args,
    state: app.state,
    conversationStore: app.stores.conversations,
  });
  const core = await cancelCoreInputs(app, args);
  return {
    cancelledInboundMessageIds: [
      ...main.cancelledInboundMessageIds,
      ...core.cancelledInboundMessageIds,
    ],
    cancelledMessages: [...main.cancelledMessages, ...core.cancelledMessages],
  };
}

async function cancelCoreInputs(
  app: Pick<
    AppContext,
    "config" | "queue" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  args: {
    conversationId: string;
    inboundMessageIds?: readonly string[];
    receivedBeforeMs?: number;
  },
): Promise<{
  cancelledInboundMessageIds: string[];
  cancelledMessages: InboundMessage[];
}> {
  const dropped = await dropUnclaimedInputsWhere(
    createEngineContext(app),
    args.conversationId,
    and(
      // As main's `isPersonInput`.
      sql`${juniorTurnInbox.source} ->> 'kind' in ('web', 'slack')`,
      args.inboundMessageIds
        ? inArray(juniorTurnInbox.idempotencyKey, [...args.inboundMessageIds])
        : undefined,
      // Main compares the receive time that ingress saves, not the row's.
      // A row from before that field has only the row's, as pending shows.
      args.receivedBeforeMs === undefined
        ? undefined
        : sql`coalesce((${juniorTurnInbox.payload} ->> 'receivedAtMs')::double precision, extract(epoch from ${juniorTurnInbox.createdAt}) * 1000) <= ${args.receivedBeforeMs}`,
    ),
  );
  // As main's cancel, clear the receipts of the Slack messages it dropped.
  await clearSlackReceipts(app, dropped);
  if (dropped.length > 0) {
    await settleDroppedWork(app, args.conversationId);
  }
  return {
    cancelledInboundMessageIds: dropped.map((input) => input.idempotencyKey),
    cancelledMessages: compat__personInputMessages(
      args.conversationId,
      dropped,
    ),
  };
}

// As main's work that ended with no Turn end (chat/conversations/sql/
// store.ts:957), a cancel that leaves no open Turn and no waiting input sets
// `idle` over the `working` that the input set.
async function settleDroppedWork(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<void> {
  const db = app.sql.db();
  const [openTurn] = await db
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .limit(1);
  if (openTurn) return;
  const [waiting] = await db
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, conversationId),
        isNull(juniorTurnInbox.turnId),
        isNull(juniorTurnInbox.droppedAt),
      ),
    )
    .limit(1);
  if (waiting) return;
  // Main's work after a flip keeps `working`, as the heartbeat's settle
  // does (`settleStaleWorkingConversations`).
  const [mainActive] = await db
    .select({ id: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(
      and(
        eq(juniorConversations.conversationId, conversationId),
        mainExecutionIsActiveSql(juniorConversations),
      ),
    )
    .limit(1);
  if (mainActive) return;
  await setConversationStatus(db, [conversationId], {
    status: "idle",
    replaces: "working",
  });
}
