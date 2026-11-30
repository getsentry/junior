// The user intent that Guardian reads for a Run's actions: the text of each
// instruction that the Run's requester gave. Main's agent run and the core
// Turn host build it the same way.
import type { Actor } from "@/chat/actor";
import {
  sameActorIdentity,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import { readParentAgentTask } from "@/chat/input-tags";

/**
 * The intent of a Run with no instruction text, such as a bare @mention.
 * Action review then still runs against the evidence.
 */
export const EMPTY_USER_INTENT = "[empty]";

/**
 * True when the requester gave this instruction. No requester means an agent
 * writes the Run's instructions, so only an instruction with no Actor counts.
 */
export function isRequesterInstruction(
  provenance: ConversationMessageProvenance | undefined,
  requester: Actor | undefined,
): boolean {
  return (
    provenance?.authority === "instruction" &&
    (provenance.actor
      ? sameActorIdentity(provenance.actor, requester)
      : !requester)
  );
}

/**
 * The intent text of each of the requester's instructions, from its raw
 * text, oldest first. Other input, such as a carried Event, is evidence only.
 */
export function requesterIntentParts(
  instructions: ReadonlyArray<{
    text: string;
    provenance: ConversationMessageProvenance | undefined;
  }>,
  requester: Actor | undefined,
): string[] {
  return instructions.flatMap(({ text, provenance }) => {
    const trimmed = text.trim();
    return isRequesterInstruction(provenance, requester) && trimmed
      ? [readParentAgentTask(trimmed) ?? trimmed]
      : [];
  });
}
