import type { BaseContext } from "@/base-context";
import { readThreadLineage } from "@/threads/lineage";

export async function receivesQuietEvents(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<boolean> {
  const lineage = await readThreadLineage(app, threadId);
  return !lineage.at(-1)?.parentThreadId;
}
