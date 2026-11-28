/**
 * Who set a Watch. Setting it is a hand-off that Guardian checked
 * (`handoff-check` in `design/guardian.md`), and its Turns serve that
 * instruction (`follows-instruction`).
 */
import { actorSchema, type Actor } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { ConversationMessageProvenance } from "@/chat/conversations/provenance";

/**
 * The person whose instruction the Watch serves. `brief` marks a Watch that a
 * Run set from an agent's brief: the brief is that person's instruction
 * there. `plugin` names the plugin whose code wrote the intent.
 */
export const watchCreatorSchema = z
  .object({
    actor: actorSchema.optional(),
    brief: z.literal(true).optional(),
    plugin: z.string().optional(),
  })
  .strict();

export type WatchCreator = z.output<typeof watchCreatorSchema>;

export const eventTaskFactsSchema = z.object({
  about: z.string().optional(),
  instructions: z.string().min(1),
  guidance: z.string().optional(),
  people: z.array(z.string()).optional(),
  trustedSummary: z.string().optional(),
  verifiedDetails: z.record(z.string(), z.unknown()).optional(),
  externalText: z.string().optional(),
  doneBy: z
    .object({ mention: z.string(), handle: z.string().optional() })
    .optional(),
  /** The Event author's own text and who wrote it. It is context. */
  authorText: z
    .object({
      text: z.string().min(1),
      authorId: z.string().optional(),
      authorName: z.string().optional(),
      verified: z.boolean(),
    })
    .optional(),
  /** The Event author's linked account is the Watch creator's. */
  authorIsCreator: z.literal(true).optional(),
});

/** Facts for one Watch Event, saved so several Events can share one message. */
export type EventTaskFacts = z.output<typeof eventTaskFactsSchema>;

/**
 * The Watch that started a Turn: who set it, and the saved facts of each
 * Event, whose `instructions` are the Watch's intent.
 */
export const turnWatchSchema = z.object({
  creator: watchCreatorSchema,
  events: z.array(eventTaskFactsSchema),
});

export type TurnWatch = z.output<typeof turnWatchSchema>;

/**
 * Return who sets a Watch in this Run: the person whose instruction the Run
 * serves. A Run that follows an agent's brief, such as a child, serves the
 * person the brief serves, its Actor. A Watch Turn passes on its own
 * creator. A Run with no requester, such as another Event Turn, sets a Watch
 * with no creator.
 */
export function watchCreatorFor(run: {
  actor?: Actor | undefined;
  provenance?: ConversationMessageProvenance | undefined;
  watch?: TurnWatch | undefined;
}): WatchCreator | undefined {
  if (run.watch) {
    // A Watch that a Watch Turn sets is the agent's, not the plugin's.
    const { plugin: _plugin, ...creator } = run.watch.creator;
    return creator;
  }
  const person =
    run.actor && run.actor.platform !== "system" ? run.actor : undefined;
  if (run.provenance) {
    if (run.provenance.authority !== "instruction") return undefined;
    return run.provenance.actor
      ? { actor: run.provenance.actor }
      : { ...(person ? { actor: person } : undefined), brief: true };
  }
  return person ? { actor: person } : undefined;
}
