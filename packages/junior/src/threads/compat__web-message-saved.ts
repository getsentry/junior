import type { AppContext } from "@/app/context-types";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { hasInput } from "@/core/turn/inbox";

export async function compat__webMessageSaved(
  app: Pick<AppContext, "config" | "sql" | "state">,
  args: { conversationId: string; messageId: string },
): Promise<boolean> {
  await app.state.connect();
  const work = await getThreadWorkState({
    conversationId: args.conversationId,
    state: app.state,
  });
  return (
    work?.execution.inboundMessageIds.includes(args.messageId) === true ||
    (await hasInput(
      { executor: app.sql },
      { conversationId: args.conversationId, idempotencyKey: args.messageId },
    ))
  );
}
