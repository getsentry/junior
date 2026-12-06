// Compat: exists only while main's Turn engine can save input too; delete it
// with main's mailbox. After a flip of `JUNIOR_TURN_ENGINE`, a Slack retry
// can reach the deployment of the engine that did not save the message.
import type { AppContext } from "@/app/context-types";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { withSavedInboundMessageIds } from "@/chat/task-execution/state";
import type { createEngineContext } from "./engine-context";

/**
 * Run core's save of a Conversation's inputs under main's mailbox lock, with
 * the keys that main's mailbox saved: main's inbound message id is core's
 * input key. The save records the keys it wrote, which main's save checks
 * under the same lock, so main saves none of them again. Call it outside a
 * transaction, so the save commits before the lock is released.
 */
export async function compat__withMainSavedKeys<R>(
  app: Pick<AppContext, "state">,
  conversationId: string,
  save: (
    mainSaved: ReadonlySet<string>,
    recordSaved: (keys: readonly string[]) => Promise<void>,
  ) => Promise<R>,
): Promise<R> {
  return await withSavedInboundMessageIds(
    { conversationId, state: app.state },
    save,
  );
}

/**
 * Writes one core input with `write`, and `working` in its commit when it
 * was written, unless main's mailbox saved its key: then it is a duplicate.
 */
export async function compat__writeUnlessMainSaved<
  I extends { conversationId: string; idempotencyKey: string },
  R extends string,
>(
  app: Pick<AppContext, "state">,
  engine: ReturnType<typeof createEngineContext>,
  input: I,
  showsWorking: boolean,
  write: (input: I) => Promise<R>,
): Promise<R | "duplicate"> {
  return await compat__withMainSavedKeys(
    app,
    input.conversationId,
    async (mainSaved, recordSaved) => {
      if (mainSaved.has(input.idempotencyKey)) return "duplicate";
      const written = await engine.executor.transaction(async () => {
        const result = await write(input);
        if (result === "written" && showsWorking) {
          await setConversationStatus(
            engine.executor.db(),
            [input.conversationId],
            { status: "working" },
          );
        }
        return result;
      });
      // A duplicate is core's own earlier write, whose record can have
      // failed after its commit, so it records the key again.
      if (written === "written" || written === "duplicate") {
        await recordSaved([input.idempotencyKey]);
      }
      return written;
    },
  );
}
