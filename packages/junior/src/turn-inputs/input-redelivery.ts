import { sql } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { mergeUnclaimedInputPayload, type TurnInput } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import type { TurnInputPayload } from "@/turn-records/input-payload";

export async function keepFilesOfDuplicateInput(
  engine: Pick<EngineContext, "executor">,
  duplicate: Pick<TurnInput, "threadId" | "idempotencyKey"> & {
    payload: TurnInputPayload;
  },
): Promise<void> {
  const { slackFiles, storedAttachments } = duplicate.payload;
  if (!slackFiles && !storedAttachments) return;
  await mergeUnclaimedInputPayload(
    engine,
    duplicate,
    {
      ...(slackFiles && { slackFiles }),
      ...(storedAttachments && { storedAttachments }),
    },
    sql`${juniorTurnInbox.payload} -> 'slackFiles' is null and ${juniorTurnInbox.payload} -> 'storedAttachments' is null`,
  );
}
