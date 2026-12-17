import {
  AGENT_HISTORY_ITEM_TYPES,
  type AgentHistoryItem,
  agentHistoryItemSchema,
  HISTORY_REPLACEMENT_TYPES,
  historyReplacementDataSchema,
  type HistoryReplacementData,
  isHistoryReplacement,
  isHistoryReplacementType,
} from "./items";
import * as z from "zod";
import type { juniorThreadEvents } from "@/db/schema/thread-events";

type EventRow = typeof juniorThreadEvents.$inferSelect;

export type AgentHistoryType = (
  | AgentHistoryItem
  | HistoryReplacementData
)["type"];

const messageFieldsSchema = z.record(z.string(), z.unknown());
const replacementEntrySchema = z.object({ item: z.string() }).passthrough();
const agentHistoryTypes: ReadonlySet<string> = new Set([
  ...AGENT_HISTORY_ITEM_TYPES,
  ...HISTORY_REPLACEMENT_TYPES,
]);

export function isAgentHistoryType(type: string): type is AgentHistoryType {
  return agentHistoryTypes.has(type);
}

export function isAgentHistoryData<T extends { type: string }>(
  data: T,
): data is Extract<T, { type: AgentHistoryType }> {
  return isAgentHistoryType(data.type);
}

export function encodeAgentHistoryPayload(
  data: AgentHistoryItem | HistoryReplacementData,
): { schemaVersion: 2; payload: Record<string, unknown> } {
  if (isHistoryReplacement(data)) {
    const { type: _, ...payload } = data;
    return {
      schemaVersion: 2,
      payload: {
        ...payload,
        replacementHistory: data.replacementHistory.map(
          ({ item, ...entry }) => ({
            ...entry,
            item: JSON.stringify(item),
          }),
        ),
      },
    };
  }
  const { type: _, ...fields } = data;
  const { provenance, ...message }: Record<string, unknown> = fields;
  return {
    schemaVersion: 2,
    payload: {
      message: JSON.stringify(message),
      provenance,
      model: message["model"],
      provider: message["provider"],
      usage: message["usage"],
      toolCallId: message["toolCallId"],
      stopReason: message["stopReason"],
      timestamp: message["timestamp"],
      toolName: message["toolName"],
      isError: message["isError"],
    },
  };
}

export function decodeAgentHistoryPayload(
  type: AgentHistoryType,
  payload: unknown,
): Record<string, unknown> {
  const fields = messageFieldsSchema.parse(payload);
  if (isHistoryReplacementType(type)) {
    return {
      ...fields,
      replacementHistory: z
        .array(replacementEntrySchema)
        .parse(fields["replacementHistory"])
        .map(({ item, ...entry }) => {
          const parsedItem: unknown = JSON.parse(item);
          return { ...entry, item: parsedItem };
        }),
    };
  }
  const message = messageFieldsSchema.parse(
    JSON.parse(z.string().parse(fields["message"])),
  );
  if (fields["provenance"] !== undefined)
    message["provenance"] = fields["provenance"];
  return message;
}

export function agentHistoryFromRow(
  row: Pick<EventRow, "type" | "schemaVersion" | "payload">,
): AgentHistoryItem | HistoryReplacementData {
  const { type } = row;
  if (!isAgentHistoryType(type)) {
    throw new Error(`Event type ${type} is not agent history`);
  }
  const fields =
    row.schemaVersion === 2
      ? decodeAgentHistoryPayload(type, row.payload)
      : row.schemaVersion === 1
        ? messageFieldsSchema.parse(row.payload)
        : undefined;
  if (fields === undefined) {
    throw new Error(
      `Agent history row has unknown schema version ${row.schemaVersion}`,
    );
  }
  const data = { ...fields, type };
  return isHistoryReplacementType(type)
    ? historyReplacementDataSchema.parse(data)
    : agentHistoryItemSchema.parse(data);
}
