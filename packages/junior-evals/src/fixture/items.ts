import type { AppContext } from "@/app/context";
import { listReplyActionItems } from "@/inbox/store";

export async function readAskedRequests(
  app: AppContext,
  conversationId: string,
): Promise<unknown[]> {
  return (await listReplyActionItems(app.sql.db(), conversationId)).flatMap(
    (item) => (item.request ? [item.request] : []),
  );
}
