import type { Source } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { Actor } from "@/chat/actor";
import type { ThreadMessageProvenance } from "@/threads/provenance";
import type { PiMessage } from "@/core/model/pi-messages";
import { readCoreCompletedTurn } from "@/turn-steps/completed-turn";

const CORE_TURN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CompletedTurn = {
  threadId: string;
  turnId: string;
  completedAtMs: number;
  source: Source | undefined;
  actor: Actor | undefined;
  actors: Actor[];
  dispatchId: string | undefined;
  messages: Array<{
    message: PiMessage;
    provenance: ThreadMessageProvenance;
  }>;
};

export async function readCompletedTurn(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  turnId: string,
): Promise<CompletedTurn | undefined> {
  return CORE_TURN_ID.test(turnId)
    ? await readCoreCompletedTurn(app, turnId)
    : undefined;
}
