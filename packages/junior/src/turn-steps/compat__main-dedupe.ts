import type { AppContext } from "@/app/context-types";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { withSavedInboundMessageIds } from "@/chat/task-execution/state";
import type { createEngineContext } from "./engine-context";

export async function compat__withMainSavedKeys<R>(
  app: Pick<AppContext, "state">,
  threadId: string,
  save: (
    mainSaved: ReadonlySet<string>,
    recordSaved: (keys: readonly string[]) => Promise<void>,
  ) => Promise<R>,
): Promise<R> {
  return await withSavedInboundMessageIds(
    { conversationId: threadId, state: app.state },
    save,
  );
}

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
          await setThreadStatus(engine.executor.db(), [input.conversationId], {
            status: "working",
          });
        }
        return result;
      });
      if (written === "written" || written === "duplicate") {
        await recordSaved([input.idempotencyKey]);
      }
      return written;
    },
  );
}
