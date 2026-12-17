import { actorSchema, type Actor } from "@sentry/junior-plugin-api";
import * as z from "zod";

const threadMessageAuthoritySchema = z.union([
  z.literal("instruction"),
  z.literal("context"),
]);

export const threadMessageProvenanceSchema = z
  .object({
    authority: threadMessageAuthoritySchema,
    actor: actorSchema.optional(),
  })
  .strict();

export type ThreadMessageProvenance = z.output<
  typeof threadMessageProvenanceSchema
>;

export function instructionProvenanceFor(
  actor: Actor | undefined,
): ThreadMessageProvenance {
  return actor
    ? { authority: "instruction", actor }
    : { authority: "instruction" };
}

export const agentInstructionProvenance: ThreadMessageProvenance = {
  authority: "instruction",
};

export const contextProvenance: ThreadMessageProvenance = {
  authority: "context",
};

function actorIdentityKey(actor: Actor): string {
  if (actor.platform === "system") {
    return `system ${actor.name}`;
  }
  return actor.platform === "slack"
    ? `slack\u0000${actor.teamId}\u0000${actor.userId}`
    : `${actor.platform}\u0000${actor.userId}`;
}

export function sameActorIdentity(
  left: Actor | undefined,
  right: Actor | undefined,
): boolean {
  return Boolean(
    left && right && actorIdentityKey(left) === actorIdentityKey(right),
  );
}

export function instructionActors(
  provenance: ThreadMessageProvenance[],
): Actor[] {
  const seen = new Set<string>();
  const actors: Actor[] = [];
  for (const entry of provenance) {
    if (entry.authority !== "instruction" || !entry.actor) {
      continue;
    }
    const identity = actorIdentityKey(entry.actor);
    if (seen.has(identity)) {
      continue;
    }
    seen.add(identity);
    actors.push(entry.actor);
  }
  return actors;
}
