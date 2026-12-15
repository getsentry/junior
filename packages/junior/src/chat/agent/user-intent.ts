import type { Actor } from "@/chat/actor";
import {
  sameActorIdentity,
  type ThreadMessageProvenance,
} from "@/threads/provenance";
import { readParentAgentTask } from "@/chat/input-tags";

export const EMPTY_USER_INTENT = "[empty]";

export function isRequesterInstruction(
  provenance: ThreadMessageProvenance | undefined,
  requester: Actor | undefined,
): boolean {
  return (
    provenance?.authority === "instruction" &&
    (provenance.actor
      ? sameActorIdentity(provenance.actor, requester)
      : !requester)
  );
}

export function requesterIntentParts(
  instructions: ReadonlyArray<{
    text: string;
    provenance: ThreadMessageProvenance | undefined;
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
