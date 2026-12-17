import {
  type AgentHistoryItem,
  piMessageFromHistoryItem,
} from "@/core/history/items";
import type { ThreadEvent, ThreadEventData } from "@/threads/history";
import { piMessageSchema, type PiMessage } from "@/core/model/pi-messages";
import { CORE_HOST_EVENT_TYPES } from "@/core/history/host-event-types";
import {
  type ThreadMessageProvenance,
  contextProvenance,
  threadMessageProvenanceSchema,
} from "@/threads/provenance";
type AuthorizationCompletedEventData = Extract<
  ThreadEventData,
  { type: "authorization_completed" }
>;

export interface PiThreadProjection {
  messages: PiMessage[];
  provenance: ThreadMessageProvenance[];
  replacementSeq: number | undefined;
}

export interface PiThreadEventProjection extends PiThreadProjection {
  seqs: number[];
}

export function authorizationCompletedText({
  kind,
  provider,
}: Pick<AuthorizationCompletedEventData, "kind" | "provider">): string {
  const label = kind === "mcp" ? "MCP authorization" : "Authorization";
  return `${label} completed for provider "${provider}". Continue the newest request that waited for it and retry the provider operation. If a later message from the person dropped that request, do not continue it; say only that ${provider} is connected.`;
}

function authorizationObservationMessage(
  data: AuthorizationCompletedEventData,
  createdAtMs: number,
): PiMessage {
  return piMessageSchema.parse({
    role: "user",
    content: [{ type: "text", text: authorizationCompletedText(data) }],
    timestamp: createdAtMs,
  });
}

export function historyItemProvenance(
  data: AgentHistoryItem,
): ThreadMessageProvenance {
  return data.type === "user_message"
    ? threadMessageProvenanceSchema.parse(data.provenance)
    : contextProvenance;
}

export function projectThreadEvents(
  events: ThreadEvent[],
  options: { maxSeq?: number } = {},
): PiThreadEventProjection {
  const messages: PiMessage[] = [];
  const provenance: ThreadMessageProvenance[] = [];
  const seqs: number[] = [];
  let replacementSeq: number | undefined;

  for (const event of events) {
    if (options.maxSeq !== undefined && event.seq > options.maxSeq) break;
    if (
      event.data.type === "unknown" &&
      CORE_HOST_EVENT_TYPES.has(event.data.originalType)
    ) {
      continue;
    }
    if (event.data.type === "unknown") {
      throw new Error(
        `Unsupported conversation event "${event.data.originalType}" at seq ${event.seq} (schema version ${event.schemaVersion})`,
      );
    }
    if (
      event.data.type === "compaction_requested" ||
      event.data.type === "compaction_prepared"
    ) {
      continue;
    }
    if (event.data.type === "compaction" || event.data.type === "handoff") {
      replacementSeq = event.seq;
      for (const replacement of event.data.replacementHistory) {
        const message = piMessageFromHistoryItem(replacement.item);
        messages.push(message);
        provenance.push(historyItemProvenance(replacement.item));
        seqs.push(replacement.sourceEventSeq ?? event.seq);
      }
      continue;
    }
    if (
      event.data.type === "user_message" ||
      event.data.type === "assistant_message" ||
      event.data.type === "tool_result" ||
      event.data.type === "system_message"
    ) {
      const message = piMessageFromHistoryItem(event.data);
      messages.push(message);
      provenance.push(historyItemProvenance(event.data));
      seqs.push(event.seq);
      continue;
    }
    if (event.data.type === "authorization_completed") {
      messages.push(
        authorizationObservationMessage(event.data, event.createdAtMs),
      );
      provenance.push(contextProvenance);
      seqs.push(event.seq);
    }
  }

  return {
    messages,
    provenance,
    seqs,
    replacementSeq,
  };
}
