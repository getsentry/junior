import type { AppContext } from "@/app/context-types";
import { readThreadLineage } from "@/threads/lineage";

export async function receivesQuietEvents(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const lineage = await readThreadLineage(app, conversationId);
  return !lineage.at(-1)?.parentConversationId;
}
