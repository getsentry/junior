import { actorSchema, type Actor } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { ThreadMessageProvenance } from "@/threads/provenance";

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
  authorText: z
    .object({
      text: z.string().min(1),
      authorId: z.string().optional(),
      authorName: z.string().optional(),
      verified: z.boolean(),
    })
    .optional(),
  authorIsCreator: z.literal(true).optional(),
});

export type EventTaskFacts = z.output<typeof eventTaskFactsSchema>;

export const turnWatchSchema = z.object({
  creator: watchCreatorSchema,
  events: z.array(eventTaskFactsSchema),
});

export type TurnWatch = z.output<typeof turnWatchSchema>;

export function watchCreatorFor(run: {
  actor?: Actor | undefined;
  provenance?: ThreadMessageProvenance | undefined;
  watch?: TurnWatch | undefined;
}): WatchCreator | undefined {
  if (run.watch) {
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
