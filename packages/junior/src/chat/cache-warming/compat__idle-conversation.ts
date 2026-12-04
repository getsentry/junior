import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { withIdleConversation } from "@/chat/task-execution/store";
import { findOpenTurns } from "@/core/turn/state";

class CoreTurnOpenError extends Error {}

/**
 * Main's `withIdleConversation`, which sees only main's Runs, that is also
 * busy while the Conversation has an open core Turn: queued, running, or
 * waiting, as main is busy while a Run is paused. `fence` checks right before
 * the write, so it also stops a core Turn that opened during `work`.
 */
export async function compat__withIdleConversation<T>(
  app: Pick<AppContext, "sql">,
  args: { conversationId: string; state: StateAdapter },
  work: (fence: () => Promise<void>) => Promise<T>,
): Promise<T | "busy"> {
  try {
    return await withIdleConversation(args, (fence) =>
      work(async () => {
        await fence();
        const open = await findOpenTurns(
          { executor: app.sql },
          args.conversationId,
        );
        if (open.length > 0) throw new CoreTurnOpenError();
      }),
    );
  } catch (error) {
    if (error instanceof CoreTurnOpenError) return "busy";
    throw error;
  }
}
