import { defineThreadEvent } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { ThreadsContext } from "@/threads/context";
import type { AgentHistoryEntry } from "@/core/history/read";

export const DISTILLATION_REGISTRATION_NAME = "distillation";
const MAX_OBSERVATION_CHARS = 20_000;

const observationsSchema = z
  .object({
    historyVersion: z.number().int().nonnegative(),
    throughSeq: z.number().int().nonnegative(),
    observations: z.string().min(1).max(MAX_OBSERVATION_CHARS),
    workerCostMicroUsd: z.number().int().nonnegative(),
  })
  .strict();

export type RecordedObservations = z.output<typeof observationsSchema>;

export const observationsRecordedEvent = defineThreadEvent({
  name: "observations_recorded",
  version: 1,
  schema: observationsSchema,
  renderEvent: () => undefined,
});

export function fitsObservationLimit(observations: string): boolean {
  return observations.length <= MAX_OBSERVATION_CHARS;
}

export async function loadObservations(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
  historyVersion: number,
): Promise<RecordedObservations | undefined> {
  const event = await app.stores.events.loadLatestStructuredEvent(
    threadId,
    DISTILLATION_REGISTRATION_NAME,
    observationsRecordedEvent.eventName,
  );
  if (
    event?.data.type !== "structured_event" ||
    event.data.version !== observationsRecordedEvent.version
  ) {
    return undefined;
  }
  const recorded = observationsSchema.parse(event.data.content);
  return recorded.historyVersion === historyVersion ? recorded : undefined;
}

export function lastModelId(
  entries: readonly AgentHistoryEntry[],
): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const message = entries[index]!.message;
    if (message.role === "assistant") return message.model;
  }
  return undefined;
}

export function turnModelCalls(
  entries: readonly AgentHistoryEntry[],
  turnId: string,
): number {
  return entries.filter(
    (entry) => entry.turnId === turnId && entry.message.role === "assistant",
  ).length;
}
