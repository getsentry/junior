// Compat: exists only so main's readers keep working; delete the mailbox
// branch once they read `junior_turns`. A participant's cancel drops queued
// person messages: main's from its mailbox, core's as the inputs that no
// attempt claimed, so the running Turn goes on without them.
import { and, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { clearSlackReceipts } from "@/chat/providers/slack/turn-receipts";
import {
  cancelHumanFacingPendingMessages,
  type InboundMessage,
} from "@/chat/task-execution/store";
import { dropUnclaimedInputsWhere } from "@/core/turn/schedule";
import { juniorTurnInbox } from "@/db/schema";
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
  if (app.config.turnEngine !== "core") {
    return await cancelHumanFacingPendingMessages(app, {
      ...args,
      state: app.state,
      conversationStore: app.stores.conversations,
    });
  }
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
  return {
    cancelledInboundMessageIds: dropped.map((input) => input.idempotencyKey),
    cancelledMessages: compat__personInputMessages(
      args.conversationId,
      dropped,
    ),
  };
}
