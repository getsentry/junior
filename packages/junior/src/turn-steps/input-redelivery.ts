// Slack sends one message as an `app_mention` and a `message` copy, and only
// one of them can carry its files. The copy that arrives second is a
// duplicate input, so this keeps the files that the first copy lacked.
import { sql } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { replaceUnreadInputPayload, type TurnInput } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import type { TurnInputPayload } from "./input-payload";

/**
 * Stores a duplicate copy's payload in place of the stored copy's when the
 * duplicate has files, the stored copy has none, and no Turn read it yet,
 * as main does (chat/task-execution/state.ts:367-393). A read input keeps
 * its payload, as main drops a duplicate that is no longer pending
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
  await replaceUnreadInputPayload(
    engine,
    duplicate,
    sql`${juniorTurnInbox.payload} -> 'slackFiles' is null and ${juniorTurnInbox.payload} -> 'storedAttachments' is null`,
  );
}
