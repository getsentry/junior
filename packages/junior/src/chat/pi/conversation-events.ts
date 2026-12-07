/**
 * Pi adapter for Junior conversation events.
 *
 * Conversation storage owns the ordered event log. This module turns its
 * stored messages into the active Pi context.
 */
import {
  type AgentHistoryItem,
  piMessageFromHistoryItem,
} from "@/core/history/items";
import type {
  ConversationEvent,
  ConversationEventData,
} from "@/conversations/history";
import { piMessageSchema, type PiMessage } from "@/core/model/pi-messages";
import { INPUT_READ_EVENT_TYPE } from "@/core/turn/history-entries";
import { STEP_FACT_EVENT_TYPE } from "@/core/turn/step-facts";
import {
  type ConversationMessageProvenance,
  contextProvenance,
  conversationMessageProvenanceSchema,
} from "@/conversations/provenance";
type AuthorizationCompletedEventData = Extract<
  ConversationEventData,
  { type: "authorization_completed" }
>;

/** Pi context projected from one Junior model-history version. */
export interface PiConversationProjection {
  messages: PiMessage[];
  provenance: ConversationMessageProvenance[];
  replacementSeq: number | undefined;
}

/** Pi context with the source event sequence for every projected message. */
export interface PiConversationEventProjection extends PiConversationProjection {
  seqs: number[];
}

// Only the newest auth-blocked Turn resumes: `pendingAuth` holds one Turn, and
// a newer pause abandons the older one. The note names the newest request so
// the agent does not continue an older request that the person replaced.
/** The note that tells the agent a sign-in to `provider` completed. */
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

/** Who an agent history item speaks for, as the projection records it. */
export function historyItemProvenance(
  data: AgentHistoryItem,
): ConversationMessageProvenance {
  return data.type === "user_message"
    ? conversationMessageProvenanceSchema.parse(data.provenance)
    : contextProvenance;
}

/**
 * Project ordered Junior events into Pi context.
 *
 * Compaction and legacy handoff events start with replacement history. Later
 * native history events append after it.
 *
 * Host-only events are filtered, completed authorization becomes a synthetic
 * observation, and `maxSeq` reproduces an exact committed boundary.
 */
export function projectConversationEvents(
  events: ConversationEvent[],
  options: { maxSeq?: number } = {},
): PiConversationEventProjection {
  const messages: PiMessage[] = [];
  const provenance: ConversationMessageProvenance[] = [];
  const seqs: number[] = [];
  let replacementSeq: number | undefined;

  for (const event of events) {
    if (options.maxSeq !== undefined && event.seq > options.maxSeq) break;
    // A core step's fact about its Turn, and core's mark that an input was
    // read with another input's message, are bookkeeping, never model context.
    if (
      event.data.type === "unknown" &&
      (event.data.originalType === STEP_FACT_EVENT_TYPE ||
        event.data.originalType === INPUT_READ_EVENT_TYPE)
    ) {
      continue;
    }
    // Skipping an unknown active-history fact could silently change model
    // context; an upgrade migration must normalize it before replay.
    if (event.data.type === "unknown") {
      throw new Error(
        `Unsupported conversation event "${event.data.originalType}" at seq ${event.seq} (schema version ${event.schemaVersion})`,
      );
    }
    // Background compaction bookkeeping. A prepared summary enters model
    // context only through the `compaction` event that swaps it in.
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
