import type { AppContext } from "@/app/context";
import { listReplyActionItems } from "@/inbox-items/store";

export async function readAskedRequests(
  app: AppContext,
  threadId: string,
): Promise<unknown[]> {
  return (await listReplyActionItems(app.sql.db(), threadId)).flatMap((item) =>
    item.request ? [item.request] : [],
  );
}
