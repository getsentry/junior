// Compat: exists only while main's Turn engine can save input too; delete it
// with main's mailbox. After a flip of `JUNIOR_TURN_ENGINE`, a Slack retry
// can reach the deployment of the engine that did not save the message.
import type { AppContext } from "@/app/context-types";
import { withSavedInboundMessageIds } from "@/chat/task-execution/state";

/**
 * Run core's save of a Conversation's inputs under main's mailbox lock, with
 * the keys that main's mailbox saved: main's inbound message id is core's
 * input key. Main checks core's inputs under the same lock
 * (`compat__unlessCoreSaved`). Call it outside a transaction, so the save
 * commits before the lock is released.
 */
export async function compat__withMainSavedKeys<R>(
  app: Pick<AppContext, "state">,
  conversationId: string,
  save: (mainSaved: ReadonlySet<string>) => Promise<R>,
): Promise<R> {
  return await withSavedInboundMessageIds(
    { conversationId, state: app.state },
    save,
  );
}
