import type { AppContext } from "@/app/context-types";
import { readThreadLineage } from "@/threads/lineage";

export async function receivesQuietEvents(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<boolean> {
  const lineage = await readThreadLineage(app, threadId);
  return !lineage.at(-1)?.parentConversationId;
}
