import * as z from "zod";
import { piMessageSchema, type PiMessage } from "@/core/model/pi-messages";

export const messageProvenanceSchema = z.record(z.string(), z.unknown());

export type MessageProvenance = z.output<typeof messageProvenanceSchema>;

export const CONTEXT_PROVENANCE: MessageProvenance = { authority: "context" };

const userMessageEventDataSchema = z
  .object({
    type: z.literal("user_message"),
    role: z.never().optional(),
    provenance: messageProvenanceSchema,
  })
  .passthrough();

const assistantMessageEventDataSchema = z
  .object({
    type: z.literal("assistant_message"),
    role: z.never().optional(),
  })
  .passthrough();

const toolResultEventDataSchema = z
  .object({
    type: z.literal("tool_result"),
    role: z.never().optional(),
  })
  .passthrough();

const systemMessageEventDataSchema = z
  .object({
    type: z.literal("system_message"),
    role: z.never().optional(),
  })
  .passthrough();

export const agentHistoryItemSchema = z.discriminatedUnion("type", [
  userMessageEventDataSchema,
  assistantMessageEventDataSchema,
  toolResultEventDataSchema,
  systemMessageEventDataSchema,
]);

export type AgentHistoryItem = z.output<typeof agentHistoryItemSchema>;

const nativeReplacementHistoryItemSchema = z
  .object({
    item: agentHistoryItemSchema,
    sourceEventSeq: z.number().int().nonnegative().optional(),
  })
  .strict();

export const replacementHistorySchema = z.array(
  nativeReplacementHistoryItemSchema,
);

export const HISTORY_BASE_TYPE = "history_base";

export const historyBaseDataSchema = z
  .object({
    type: z.literal(HISTORY_BASE_TYPE),
    sourceConversationId: z.string().min(1),
    historyVersion: z.number().int().nonnegative(),
    throughSeq: z.number().int().nonnegative(),
    toolResults: z
      .array(
        z
          .object({
            toolCallId: z.string().min(1),
            toolName: z.string().min(1),
            text: z.string(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export type HistoryBase = Omit<z.output<typeof historyBaseDataSchema>, "type">;

export const HISTORY_REPLACEMENT_TYPES = ["compaction", "handoff"] as const;

export const historyReplacementDataSchema = z
  .object({
    type: z.enum(HISTORY_REPLACEMENT_TYPES),
    replacementHistory: replacementHistorySchema,
  })
  .passthrough();

export type HistoryReplacementData = z.output<
  typeof historyReplacementDataSchema
>;

// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is zod's object API field.
const typeOf = <T extends string>(option: { shape: { type: { value: T } } }) =>
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is zod's object API field.
  option.shape.type.value;

export const AGENT_HISTORY_ITEM_TYPES =
  agentHistoryItemSchema.options.map(typeOf);

const historyReplacementTypes: ReadonlySet<string> = new Set(
  HISTORY_REPLACEMENT_TYPES,
);

export function isHistoryReplacementType(type: string): boolean {
  return historyReplacementTypes.has(type);
}

export function isHistoryReplacement(
  data: AgentHistoryItem | HistoryReplacementData,
): data is HistoryReplacementData {
  return isHistoryReplacementType(data.type);
}

export const historyReplacementSchema = z
  .object({
    data: historyReplacementDataSchema,
    createdAtMs: z.number().finite(),
  })
  .strict();

export type HistoryReplacement = z.output<typeof historyReplacementSchema>;

export function historyItemFromPiMessage(
  message: PiMessage,
  provenance: MessageProvenance,
): AgentHistoryItem {
  const parsed = piMessageSchema.parse(message);
  const { role, ...fields } = parsed;
  if (role === "user") {
    return agentHistoryItemSchema.parse({
      ...fields,
      type: "user_message",
      provenance,
    });
  }
  if (role === "assistant") {
    return agentHistoryItemSchema.parse({
      ...fields,
      type: "assistant_message",
    });
  }
  if (role === "toolResult") {
    return agentHistoryItemSchema.parse({
      ...fields,
      type: "tool_result",
    });
  }
  return agentHistoryItemSchema.parse({
    ...fields,
    type: "system_message",
  });
}

export function piMessageFromHistoryItem(data: AgentHistoryItem): PiMessage {
  if (data.type === "user_message") {
    const { type: _, provenance: __, ...fields } = data;
    return piMessageSchema.parse({ ...fields, role: "user" });
  }
  if (data.type === "assistant_message") {
    const { type: _, ...fields } = data;
    return piMessageSchema.parse({ ...fields, role: "assistant" });
  }
  if (data.type === "system_message") {
    const { type: _, ...fields } = data;
    return piMessageSchema.parse({ ...fields, role: "system" });
  }
  const { type: _, ...fields } = data;
  return piMessageSchema.parse({ ...fields, role: "toolResult" });
}
