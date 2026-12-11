/**
 * What the agent left for people in one Conversation: its action items.
 * Tests read them through the runtime's store, so a `codemode` call, whose
 * input the results do not show, counts too.
 */
import type { AppContext } from "@/app/context";
import { listReplyActionItems } from "@/inbox/store";

/** The questions that the agent asks in the Conversation's open action items. */
export async function readAskedRequests(
  app: AppContext,
  conversationId: string,
): Promise<unknown[]> {
  return (await listReplyActionItems(app.sql.db(), conversationId)).flatMap(
    (item) => (item.request ? [item.request] : []),
  );
}
