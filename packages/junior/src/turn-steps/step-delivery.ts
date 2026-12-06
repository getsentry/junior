// Delivery of the replies that a step commits while its Turn goes on, before
// the Turn's next step. Main posts each tool-free message before its agent
// asks the model again (src/chat/agent/index.ts:1011-1028, from message_end
// at :1375-1383).
import { and, eq, inArray } from "drizzle-orm";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { juniorTurnOutbox, juniorTurns } from "@/db/schema";
import { deliverConversation, type Delivery } from "@/delivery/deliver";
import type { HostEngineContext } from "./engine-context";

type WithStepContext = NonNullable<AdvanceTurnOptions["withStepContext"]>;

/**
 * Wraps `withStepContext` so that a step that leaves its Turn open with a
 * pending reply sends the Conversation's replies before the next step. A
 * Turn that ends sends them from its Turn-ended message.
 */
export function deliverAfterStep(
  app: Parameters<typeof deliverConversation>[0],
  engineCtx: HostEngineContext,
  args: {
    delivery: Delivery;
    botName: string;
    compat__mainWorkQueue: ConversationWorkQueue;
  },
  withStepContext: WithStepContext,
): WithStepContext {
  return (turn, run) =>
    withStepContext(turn, async () => {
      const result = await run();
      const [pending] = await engineCtx.executor
        .db()
        .select({ id: juniorTurnOutbox.id })
        .from(juniorTurnOutbox)
        .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnOutbox.turnId))
        .where(
          and(
            eq(juniorTurnOutbox.turnId, turn.turnId),
            eq(juniorTurnOutbox.state, "pending"),
            inArray(juniorTurns.state, ["queued", "running"]),
          ),
        )
        .limit(1);
      if (pending) {
        await deliverConversation(
          app,
          engineCtx,
          turn.conversationId,
          args.delivery,
          args.botName,
          args.compat__mainWorkQueue,
        );
      }
      return result;
    });
}
