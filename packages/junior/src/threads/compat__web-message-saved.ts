import type { AppContext } from "@/app/context-types";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { hasInput } from "@/core/turn/inbox";

export async function compat__webMessageSaved(
  app: Pick<AppContext, "config" | "sql" | "state">,
  args: { threadId: string; messageId: string },
): Promise<boolean> {
  await app.state.connect();
  const work = await getThreadWorkState({
    threadId: args.threadId,
    state: app.state,
  });
  return (
    work?.execution.inboundMessageIds.includes(args.messageId) === true ||
    (await hasInput(
      { executor: app.sql },
      { threadId: args.threadId, idempotencyKey: args.messageId },
    ))
  );
}
