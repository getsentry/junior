// The agent history that core gives the model: the agent history items of the
// current History version, after the History replacement that starts it, with
// a fork's History base (`./base.ts`). Every other event type is the host's,
// and core does not read it. The host gives the model its facts as inputs or
// prompt fragments, and reads the items that one Turn wrote for its checks.
import {
  AGENT_HISTORY_ITEM_TYPES,
  type AgentHistoryItem,
  HISTORY_BASE_TYPE,
  HISTORY_REPLACEMENT_TYPES,
  isHistoryReplacement,
  type MessageProvenance,
  piMessageFromHistoryItem,
} from "./items";
import {
  historyBaseFromRow,
  historyBaseSession,
  withHistoryBaseRows,
} from "./base";
import { agentHistoryFromRow } from "./rows";
import { and, asc, eq, inArray, max } from "drizzle-orm";
import type { PiMessage } from "@/core/model/pi-messages";
import { readEventCursor } from "@/conversation-events/store";
import type { EngineContext } from "@/core/engine-context";
import { juniorConversationEvents } from "@/db/schema/conversation-events";

const READ_TYPES = [
  ...AGENT_HISTORY_ITEM_TYPES,
  ...HISTORY_REPLACEMENT_TYPES,
  HISTORY_BASE_TYPE,
];

/** One message of the agent history, with its stored item and where it is. */
export type AgentHistoryEntry = {
  message: PiMessage;
  item: AgentHistoryItem;
  /**
   * The seq of the event that stores it. A History replacement's item has
   * its source event's seq when it kept one, else the replacement's seq.
   */
  seq: number;
  /** The Turn that wrote it. Undefined for a History replacement's item. */
  turnId?: string;
};

/** The current History version's agent history, as the model reads it. */
export type AgentHistory = {
  historyVersion: number;
  entries: AgentHistoryEntry[];
  /** The model session of its requests (`loadModelSession`). */
  session: string;
  /**
   * The items stored after the History replacement that starts the version.
   * Undefined when the version starts with none.
   */
  itemsAfterReplacement?: number;
};

/**
 * Loads the current History version's agent history, as the model reads it.
 * It leaves out the tool-free assistant messages whose seqs are in `omitted`,
 * such as replies that their Destination refused. Other items stay, so no
 * tool call loses its result.
 */
export async function loadAgentHistory(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  omitted: ReadonlySet<number>,
): Promise<AgentHistory> {
  const db = executor.db();
  // One statement: the current version and its events come from one snapshot.
  const currentHistoryVersionQuery = db
    .select({ historyVersion: max(juniorConversationEvents.historyVersion) })
    .from(juniorConversationEvents)
    .where(eq(juniorConversationEvents.conversationId, conversationId));
  const rows = await withHistoryBaseRows(
    executor,
    await db
      .select()
      .from(juniorConversationEvents)
      .where(
        and(
          eq(juniorConversationEvents.conversationId, conversationId),
          eq(
            juniorConversationEvents.historyVersion,
            currentHistoryVersionQuery,
          ),
          inArray(juniorConversationEvents.type, READ_TYPES),
        ),
      )
      .orderBy(asc(juniorConversationEvents.seq)),
  );
  const entries: AgentHistoryEntry[] = [];
  let itemsAfterReplacement: number | undefined;
  const baseRow = rows.find((row) => row.type === HISTORY_BASE_TYPE);
  const session = baseRow
    ? await historyBaseSession(executor, historyBaseFromRow(baseRow))
    : conversationId;
  for (const row of rows) {
    if (row.type === HISTORY_BASE_TYPE) continue;
    const data = agentHistoryFromRow(row);
    // A History replacement is the first event of its version.
    if (isHistoryReplacement(data)) {
      itemsAfterReplacement = 0;
      for (const { item, sourceEventSeq } of data.replacementHistory) {
        const message = piMessageFromHistoryItem(item);
        if (isOmitted(omitted, message, sourceEventSeq ?? row.seq)) continue;
        entries.push({
          message,
          item,
          seq: sourceEventSeq ?? row.seq,
        });
      }
      continue;
    }
    const message = piMessageFromHistoryItem(data);
    if (isOmitted(omitted, message, row.seq)) continue;
    if (itemsAfterReplacement !== undefined) {
      itemsAfterReplacement += 1;
    }
    entries.push({
      message,
      item: data,
      seq: row.seq,
      ...(row.turnId ? { turnId: row.turnId } : undefined),
    });
  }
  return {
    // A version with no agent history has only host events, so its number
    // comes from the cursor.
    historyVersion:
      rows[0]?.historyVersion ??
      (await readEventCursor(executor, conversationId)).historyVersion,
    entries,
    session,
    ...(itemsAfterReplacement === undefined
      ? undefined
      : { itemsAfterReplacement }),
  };
}

/**
 * Loads the agent history items that one Turn wrote, oldest first, as the
 * model reads them. It reads every History version, so a Turn's items stay
 * its own after a History replacement.
 */
export async function loadTurnAgentHistory(
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<PiMessage[]> {
  return (await loadTurnAgentHistoryEntries(ctx, turnId)).map(
    (entry) => entry.message,
  );
}

/**
 * Loads one Turn's agent history as `loadTurnAgentHistory`, with each seq
 * and a user message's host provenance.
 */
export async function loadTurnAgentHistoryEntries(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<
  { message: PiMessage; provenance?: MessageProvenance; seq: number }[]
> {
  const rows = await executor
    .db()
    .select()
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.turnId, turnId),
        inArray(juniorConversationEvents.type, AGENT_HISTORY_ITEM_TYPES),
      ),
    )
    .orderBy(asc(juniorConversationEvents.seq));
  return rows.flatMap((row) => {
    const data = agentHistoryFromRow(row);
    return isHistoryReplacement(data)
      ? []
      : [
          {
            message: piMessageFromHistoryItem(data),
            ...(data.type === "user_message"
              ? { provenance: data.provenance }
              : undefined),
            seq: row.seq,
          },
        ];
  });
}

function isOmitted(
  omitted: ReadonlySet<number>,
  message: PiMessage,
  seq: number,
): boolean {
  return (
    omitted.has(seq) &&
    message.role === "assistant" &&
    !message.content.some((block) => block.type === "toolCall")
  );
}
