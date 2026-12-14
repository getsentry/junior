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
import { readEventCursor } from "@/thread-events/store";
import type { EngineContext } from "@/core/engine-context";
import { juniorThreadEvents } from "@/db/schema/thread-events";

const READ_TYPES = [
  ...AGENT_HISTORY_ITEM_TYPES,
  ...HISTORY_REPLACEMENT_TYPES,
  HISTORY_BASE_TYPE,
];

export type AgentHistoryEntry = {
  message: PiMessage;
  item: AgentHistoryItem;
  seq: number;
  turnId?: string;
};

export type AgentHistory = {
  historyVersion: number;
  entries: AgentHistoryEntry[];
  session: string;
  replacementSeq?: number;
};

export async function loadAgentHistory(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  omitted: ReadonlySet<number>,
): Promise<AgentHistory> {
  const db = executor.db();
  const currentHistoryVersionQuery = db
    .select({ historyVersion: max(juniorThreadEvents.historyVersion) })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.conversationId, conversationId));
  const rows = await withHistoryBaseRows(
    executor,
    await db
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.conversationId, conversationId),
          eq(juniorThreadEvents.historyVersion, currentHistoryVersionQuery),
          inArray(juniorThreadEvents.type, READ_TYPES),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq)),
  );
  const entries: AgentHistoryEntry[] = [];
  let replacementSeq: number | undefined;
  const baseRow = rows.find((row) => row.type === HISTORY_BASE_TYPE);
  const session = baseRow
    ? await historyBaseSession(executor, historyBaseFromRow(baseRow))
    : conversationId;
  for (const row of rows) {
    if (row.type === HISTORY_BASE_TYPE) continue;
    const data = agentHistoryFromRow(row);
    if (isHistoryReplacement(data)) {
      replacementSeq = row.seq;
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
    entries.push({
      message,
      item: data,
      seq: row.seq,
      ...(row.turnId ? { turnId: row.turnId } : undefined),
    });
  }
  return {
    historyVersion:
      rows[0]?.historyVersion ??
      (await readEventCursor(executor, conversationId)).historyVersion,
    entries,
    session,
    ...(replacementSeq === undefined ? undefined : { replacementSeq }),
  };
}

export async function loadTurnAgentHistory(
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<PiMessage[]> {
  return (await loadTurnAgentHistoryEntries(ctx, turnId)).map(
    (entry) => entry.message,
  );
}

export async function loadTurnAgentHistoryEntries(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<
  { message: PiMessage; provenance?: MessageProvenance; seq: number }[]
> {
  const rows = await executor
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.turnId, turnId),
        inArray(juniorThreadEvents.type, AGENT_HISTORY_ITEM_TYPES),
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq));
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
