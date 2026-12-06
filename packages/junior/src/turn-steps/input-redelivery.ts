// Slack sends one message as an `app_mention` and a `message` copy, and only
// one of them can carry its files. The copy that arrives second is a
// duplicate input, so this keeps the files that the first copy lacked.
import { sql } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { mergeUnclaimedInputPayload, type TurnInput } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import type { TurnInputPayload } from "./input-payload";

/**
 * Adds a duplicate copy's files to the stored copy when the stored copy has
 * none and no Turn attempt took it yet, as main upgrades a pending copy and
 * keeps its timestamps (chat/task-execution/state.ts:367-393). A taken input
 * keeps its payload, as main drops a duplicate that is no longer pending
 * (chat/task-execution/state.ts:1386-1388).
 */
export async function keepFilesOfDuplicateInput(
  engine: Pick<EngineContext, "executor">,
  duplicate: Pick<TurnInput, "conversationId" | "idempotencyKey"> & {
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
